import { describe, expect, it } from "vitest";
import type { LinearClientLike } from "../src/types";
import { fetchWorkspaceUsers } from "../src/index";

/* A workspace mixes people with app accounts: integrations such as Slack and
 * Codex live in the same users list, distinguishable only by their
 * *.linear.app emails. The roster must be people only, and it must carry the
 * profile `url` verbatim (max@acme.example can live at /profiles/max7, and a
 * URL built from the name would mention nobody). */

function fakeClient(nodes: Record<string, unknown>[]): LinearClientLike {
  return {
    notifications: async () => ({ nodes: [] }),
    issues: async () => ({ nodes: [] }),
    issue: async () => {
      throw new Error("not used");
    },
    users: async () => ({ nodes }),
  } as unknown as LinearClientLike;
}

describe("fetchWorkspaceUsers", () => {
  it("returns people with verbatim urls and drops app/integration accounts", async () => {
    const users = await fetchWorkspaceUsers(
      fakeClient([
        {
          id: "u-1",
          name: "Alex Montgomery",
          displayName: "alex",
          email: "Alex@acme.example",
          url: "https://linear.app/acme/profiles/alex",
          active: true,
        },
        {
          id: "u-2",
          name: "max@acme.example",
          displayName: "max7",
          email: "max@acme.example",
          url: "https://linear.app/acme/profiles/max7",
          active: true,
        },
        {
          id: "u-slack",
          name: "Slack",
          displayName: "slack",
          email: "0a1b2c3d@integration.linear.app",
          url: "https://linear.app/acme/profiles/slack",
          active: true,
        },
        {
          id: "u-codex",
          name: "Codex",
          displayName: "codex",
          email: "4e5f6a7b@oauthapp.linear.app",
          url: "https://linear.app/acme/profiles/codex",
          active: true,
        },
        {
          id: "u-gone",
          name: "Former Employee",
          displayName: "former",
          email: "former@acme.example",
          url: "https://linear.app/acme/profiles/former",
          active: false,
        },
        // no url → unusable for mentions → dropped
        { id: "u-nourl", name: "X", displayName: "x", email: "x@acme.example", active: true },
      ]),
    );
    expect(users.map((u) => u.id)).toEqual(["u-1", "u-2"]);
    expect(users[0].email).toBe("alex@acme.example"); // lowercased
    expect(users[1].url).toBe("https://linear.app/acme/profiles/max7");
  });

  it("throws when the client cannot list users", async () => {
    const client = fakeClient([]);
    delete (client as { users?: unknown }).users;
    await expect(fetchWorkspaceUsers(client)).rejects.toThrow(/user queries/);
  });
});

describe("fetchWorkspaceUsers — pagination", () => {
  it("walks pageInfo until the workspace is fully read", async () => {
    const page = (n: number, hasNext: boolean) => ({
      nodes: [
        {
          id: `u-${n}`,
          name: `Person ${n}`,
          displayName: `p${n}`,
          email: `p${n}@acme.example`,
          url: `https://linear.app/ws/profiles/p${n}`,
          active: true,
        },
      ],
      pageInfo: { hasNextPage: hasNext, endCursor: hasNext ? `cur-${n}` : null },
    });
    const seenAfter: (string | undefined)[] = [];
    const client = {
      notifications: async () => ({ nodes: [] }),
      issues: async () => ({ nodes: [] }),
      issue: async () => {
        throw new Error("not used");
      },
      users: async (v?: { after?: string | null }) => {
        seenAfter.push(v?.after ?? undefined);
        return seenAfter.length === 1 ? page(1, true) : page(2, false);
      },
    } as unknown as LinearClientLike;
    const users = await fetchWorkspaceUsers(client);
    expect(users.map((u) => u.id)).toEqual(["u-1", "u-2"]);
    expect(seenAfter).toEqual([undefined, "cur-1"]);
  });
});

import { fetchTeamWorkload } from "../src/index";

describe("fetchTeamWorkload", () => {
  it("groups recent assigned issues per member, capped and newest-first", async () => {
    const issue = (id: string, email: string, name: string, title: string, ts: string) => ({
      id, identifier: id, title, url: "https://x", createdAt: ts, updatedAt: ts,
      assignee: { id: "u-" + email, name, email },
      state: { id: "s", name: "In Progress", type: "started" },
      project: { name: "Website" },
    });
    const client = {
      issues: async () => ({
        nodes: [
          issue("GRO-1", "jordan@acme.example", "Jordan", "Fix the signup form", "2026-07-26T00:00:00Z"),
          issue("GRO-2", "jordan@acme.example", "Jordan", "Faster pricing page", "2026-07-27T00:00:00Z"),
          issue("GRO-3", "dana@acme.example", "Dana Ortiz", "Template library", "2026-07-20T00:00:00Z"),
          { id: "GRO-4", identifier: "GRO-4", title: "unassigned", url: "u", createdAt: "2026-07-25T00:00:00Z", updatedAt: "2026-07-25T00:00:00Z" },
        ],
      }),
    } as unknown as import("../src/types").LinearClientLike;
    const w = await fetchTeamWorkload(client);
    expect(w.map((m) => m.email)).toEqual(["jordan@acme.example", "dana@acme.example"]); // newest activity first
    expect(w[0].active).toBe(2);
    expect(w[0].recent[0].title).toContain("GRO-1 Fix the signup form");
    expect(w[0].recent[0].project).toBe("Website");
  });
});
