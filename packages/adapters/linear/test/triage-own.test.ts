/* Every new ticket in Triage reaches the owner, whoever it is assigned to.
 * Linear's "triage rotation" notice for a ticket still in Triage joins that
 * card; one for a ticket that already left Triage needs nothing. */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AdapterContext } from "@mission-control/core";
import { classifyNotification, createLinearSourceWithClient } from "../src/source";
import type { LinearClientLike, LinearIssueNode, LinearNotificationNode } from "../src/types";

const NOW = new Date("2026-11-27T12:00:00Z");
beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterAll(() => vi.useRealTimers());

const owner: AdapterContext = {
  userId: "alex@acme.example",
  config: {
    owner: { email: "alex@acme.example", name: "Alex Montgomery", firstName: "Alex", linearUserEmail: "alex@acme.example" },
    linear: { triageTeam: "GRO", triageStatus: "Triage", lookbackDays: 7 },
    slack: { lookbackDays: 3 },
    freshHours: 24,
  },
  credentials: { apiKey: "lin_api_fake" },
  autoClear: { linear: true },
};

const triageState = { id: "st", name: "Triage", type: "triage" };
const rory = { id: "u-rory", name: "Rory Lane", email: "rory@acme.example" };
const cory = { id: "u-cory", name: "Cory Blackwell", email: "cory@acme.example" };
const evie = { id: "u-evie", name: "Evangeline Strickland", email: "evie@acme.example" };
const alex = { id: "u-alex", name: "Alex Montgomery", email: "alex@acme.example" };
const team = { id: "t1", name: "GRO", key: "GRO" };

function ticket(n: number, assignee: typeof cory | null, creator = rory): LinearIssueNode {
  return {
    id: `iss-${n}`,
    identifier: `GRO-${n}`,
    title: `Ticket ${n}`,
    url: `https://linear.app/x/issue/GRO-${n}`,
    createdAt: "2026-11-27T09:00:00.000Z",
    updatedAt: "2026-11-27T10:00:00.000Z",
    priority: 0,
    state: triageState,
    assignee: assignee ?? undefined,
    creator,
    team,
  } as unknown as LinearIssueNode;
}

const forCory = ticket(901, cory); // Rory filed it for Cory, who is on the triage list
const forEvie = ticket(902, evie); // assigned to someone who is not on the list
const forMe = ticket(903, alex);
const nobody = ticket(904, null);
const leftTriage = { ...ticket(905, cory), state: { id: "sb", name: "Backlog", type: "backlog" } } as LinearIssueNode;

function notif(id: string, type: string, issue: LinearIssueNode, subtitle = ""): LinearNotificationNode {
  return {
    id,
    type,
    createdAt: "2026-11-27T10:00:00.000Z",
    readAt: null,
    title: issue.title,
    subtitle,
    actor: rory,
    issue,
  } as unknown as LinearNotificationNode;
}

function fakeClient(inbox: LinearNotificationNode[]) {
  const archived: string[] = [];
  const client: LinearClientLike = {
    async notifications() {
      return { nodes: inbox };
    },
    async issues(variables) {
      const filter = (variables?.filter ?? {}) as Record<string, unknown>;
      if ("team" in filter) return { nodes: [forCory, forEvie, forMe, nobody] };
      return { nodes: [] };
    },
    async issue() {
      throw new Error("not used");
    },
    async notificationUpdate(id) {
      archived.push(id);
      return { success: true };
    },
    async notificationArchive(id: string) {
      archived.push(id);
      return { success: true };
    },
  } as LinearClientLike;
  return { client, archived };
}

describe("the triage lane shows every ticket in Triage", () => {
  it("whoever it is assigned to: a teammate, someone else, the owner or nobody", async () => {
    const { client } = fakeClient([]);
    const res = await createLinearSourceWithClient(client, owner).poll(null);
    const byKey = (k: string) => res.items.find((i) => i.sourceMeta.key === k);
    expect(res.items.map((i) => i.sourceMeta.key).sort()).toEqual(["GRO-901", "GRO-902", "GRO-903", "GRO-904"]);
    expect(byKey("GRO-901")!.kind).toBe("issue_triage");
    expect(byKey("GRO-902")!.kind).toBe("issue_triage");
    expect(byKey("GRO-903")!.kind).toBe("issue_mine");
    expect(byKey("GRO-904")!.kind).toBe("issue_triage");
    expect(byKey("GRO-901")!.body.snippet.startsWith("[GRO Triage] ")).toBe(true);
    expect(res.inbox?.triage).toBe(4);
    // the lane fully lists the queue, so a card whose ticket left Triage closes
    expect(res.reconcile?.kinds).toEqual(["issue_triage"]);
  });
});

describe("Linear's triage rotation notices", () => {
  it("join the card while the ticket is in Triage; one for a ticket that left is cleaned", async () => {
    const inbox = [
      notif("n-cory", "triageResponsibilityIssueAddedToTriage", forCory, "Issue added to GRO triage"),
      notif("n-evie", "triageResponsibilityIssueAddedToTriage", forEvie, "Issue added to GRO triage"),
      notif("n-gone", "triageResponsibilityIssueAddedToTriage", leftTriage, "Issue accepted from GRO triage"),
    ];
    const { client, archived } = fakeClient(inbox);
    const res = await createLinearSourceWithClient(client, owner).poll(null);
    expect(res.inbox).toMatchObject({ unread: 3, surfaced: 2, cleaned: 1, stranded: 0 });
    expect(archived).toEqual(["n-gone"]);
    expect(res.cleared?.map((c) => c.rule)).toEqual(["triage_left"]);
    // the two notices stay unread in Linear, tied to their routing cards
    const coryCard = res.items.find((i) => i.sourceMeta.key === "GRO-901")!;
    expect(coryCard.sourceMeta.notificationIds).toEqual(["n-cory"]);
    expect(res.inboxUnread?.map((u) => u.id).sort()).toEqual(["n-cory", "n-evie"]);
    // no card for the ticket that already left Triage
    expect(res.items.some((i) => i.sourceMeta.key === "GRO-905")).toBe(false);
  });

  it("are decided by where the ticket is, never by who owns it or the notice's wording", () => {
    const base = {
      type: "triageResponsibilityIssueAddedToTriage",
      actorName: "Rory Lane",
      isBot: false,
      issueClosed: false,
      hasIssue: true,
      subtitle: "Issue declined from GRO triage",
    };
    for (const ownerIsAssignee of [true, false]) {
      const who = { ownerInvolved: ownerIsAssignee, ownerIsAssignee };
      expect(classifyNotification({ ...base, ...who, issueInTriage: true })).toMatchObject({ surface: true, autoRead: false });
      expect(classifyNotification({ ...base, ...who, issueInTriage: false })).toMatchObject({
        surface: false,
        autoRead: true,
        rule: "triage_left",
      });
    }
  });

  it("a mention on a teammate's ticket is still a mention", () => {
    const cls = classifyNotification({
      type: "issueMention",
      actorName: "Rory Lane",
      isBot: false,
      issueClosed: false,
      ownerInvolved: false,
      ownerIsAssignee: false,
      hasIssue: true,
    });
    expect(cls).toMatchObject({ surface: true, weight: "mention" });
  });
});
