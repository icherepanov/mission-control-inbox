import { describe, expect, it } from "vitest";
import type { AdapterContext } from "@mission-control/core";
import { createResolvedLinearClient } from "../src/resolved-client";
import type { RawRequest } from "../src/resolved-client";

const ctx: AdapterContext = {
  userId: "alex@acme.example",
  config: {
    owner: { email: "alex@acme.example", name: "Alex", firstName: "Alex" },
    linear: { triageTeam: "GRO", triageStatus: "Triage", lookbackDays: 7 },
    slack: { lookbackDays: 3 },
    freshHours: 24,
  },
  credentials: { apiKey: "lin_test" },
};

const rawIssue = (id: string) => ({
  id,
  identifier: `GRO-${id}`,
  title: "t",
  description: "d",
  url: `https://linear.app/x/issue/GRO-${id}`,
  updatedAt: "2026-07-23T00:00:00.000Z",
  createdAt: "2026-07-20T00:00:00.000Z",
  state: { id: "s1", name: "Todo", type: "unstarted" },
  assignee: { id: "u1", name: "Jordan", email: "jordan@acme.example" },
  creator: { id: "u2", name: "Alex", email: "alex@acme.example" },
  project: { name: "Website" },
});

function fakeRaw(log: { query: string; variables?: Record<string, unknown> }[]): RawRequest {
  return async (query, variables) => {
    log.push({ query, variables });
    if (query.includes("SweepNotifications")) {
      return {
        data: {
          notifications: {
            nodes: [
              {
                id: "n1",
                type: "issueMention",
                createdAt: "2026-07-23T01:00:00.000Z",
                readAt: null,
                actor: { id: "u3", name: "Rory" },
                issue: rawIssue("1"),
              },
              { id: "n2", type: "projectUpdate", createdAt: "2026-07-23T01:00:00.000Z", readAt: null },
            ],
          },
        },
      };
    }
    if (query.includes("SweepComments")) {
      const ids = (variables?.ids ?? []) as string[];
      return {
        data: {
          issues: {
            nodes: ids.map((id) => ({
              id,
              comments: { nodes: [{ id: "c" + id, body: "done, see plan", createdAt: "2026-07-23T02:00:00.000Z", user: { name: "Cory" } }] },
            })),
          },
        },
      };
    }
    return { data: { issues: { nodes: [rawIssue("2"), rawIssue("3")] } } };
  };
}

describe("createResolvedLinearClient", () => {
  it("answers notifications with pre-resolved plain relations (no lazy fetches)", async () => {
    const log: { query: string }[] = [];
    const client = createResolvedLinearClient(ctx, fakeRaw(log));
    const conn = await client.notifications({ first: 50 });
    expect(conn.nodes).toHaveLength(2);
    const n = conn.nodes[0];
    // relations are plain values: awaiting them must not add requests
    const issue = await n.issue;
    const actor = await n.actor;
    expect(issue?.identifier).toBe("GRO-1");
    expect((await issue?.state)?.type).toBe("unstarted");
    expect(actor?.name).toBe("Rory");
    expect(n.issueId).toBe("1");
    expect(log).toHaveLength(1);
  });

  it("answers an issues lane with one query and forwards the filter", async () => {
    const log: { query: string; variables?: Record<string, unknown> }[] = [];
    const client = createResolvedLinearClient(ctx, fakeRaw(log));
    const conn = await client.issues({ first: 100, filter: { team: { name: { eq: "GRO" } } } });
    expect(conn.nodes.map((i) => i.identifier)).toEqual(["GRO-2", "GRO-3"]);
    expect(log).toHaveLength(1);
    expect(log[0].variables?.filter).toEqual({ team: { name: { eq: "GRO" } } });
  });

  it("collapses concurrent comments() calls into ONE batched query", async () => {
    const log: { query: string; variables?: Record<string, unknown> }[] = [];
    const client = createResolvedLinearClient(ctx, fakeRaw(log));
    const conn = await client.issues({ first: 50 });
    const [c1, c2] = await Promise.all(
      conn.nodes.map((i) => i.comments!({ first: 20 })),
    );
    expect(c1.nodes[0].body).toBe("done, see plan");
    expect(c2.nodes).toHaveLength(1);
    const commentQueries = log.filter((l) => l.query.includes("SweepComments"));
    expect(commentQueries).toHaveLength(1);
    expect(commentQueries[0].variables?.ids).toEqual(["2", "3"]);
  });

  /* Linear lists a connection newest first: `last: N` is the OLDEST N, and a
   * brief built from those never sees where the discussion ended. */
  it("asks for the newest comments, never the oldest", async () => {
    const log: { query: string; variables?: Record<string, unknown> }[] = [];
    const client = createResolvedLinearClient(ctx, fakeRaw(log));
    const conn = await client.issues({ first: 50 });
    await Promise.all(conn.nodes.map((i) => i.comments!({ first: 20 })));
    const q = log.find((l) => l.query.includes("SweepComments"))!.query;
    expect(q).toMatch(/comments\(first: \d+\)/);
    expect(q).not.toMatch(/comments\(last:/);
  });

  it("splits a sweep with many issues into chunks of 50, so none goes without comments", async () => {
    const log: { query: string; variables?: Record<string, unknown> }[] = [];
    const base = fakeRaw(log);
    const many: RawRequest = async (query, variables) =>
      query.includes("SweepComments")
        ? base(query, variables)
        : { data: { issues: { nodes: Array.from({ length: 120 }, (_, i) => rawIssue(String(i))) } } };
    const client = createResolvedLinearClient(ctx, many);
    const conn = await client.issues({ first: 100 });
    // a sweep asks for every issue's comments in the same tick
    const conns = await Promise.all(conn.nodes.map((i) => i.comments!({ first: 20 })));
    expect(conns.every((c) => c.nodes.length === 1)).toBe(true);
    const chunks = log.filter((l) => l.query.includes("SweepComments")).map((l) => (l.variables?.ids as string[]).length);
    expect(chunks).toEqual([50, 50, 20]);
  });
});
