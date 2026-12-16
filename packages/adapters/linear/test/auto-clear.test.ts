/* Auto-clear is OPT-IN. Without `ctx.autoClear.linear` the sweep must make
 * ZERO writes to Linear: no noise dismissal, no ack of the notifications it
 * turned into cards. The noise surfaces as a quiet card instead, so nothing
 * is left unread-and-invisible. With the flag the noise is cleared in Linear,
 * and every write carries the rule that fired, for the audit log.
 *
 * An inbox that marks itself read without its owner's consent hides
 * @mentions, which is why the default is off. */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AdapterContext } from "@mission-control/core";
import { createLinearSourceWithClient, describeNotifType } from "../src/source";
import type { LinearClientLike, LinearNotificationNode } from "../src/types";

const NOW = new Date("2026-07-18T12:00:00Z");
beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterAll(() => vi.useRealTimers());

const base: AdapterContext = {
  userId: "max@acme.example",
  config: {
    owner: { email: "max@acme.example", name: "Max", firstName: "Max", linearUserEmail: "max@acme.example" },
    linear: { triageTeam: "GRO", triageStatus: "Triage", lookbackDays: 7 },
    slack: { lookbackDays: 3 },
    freshHours: 24,
  },
  credentials: { apiKey: "lin_api_fake" },
};

const issue = {
  id: "iss-1",
  identifier: "GRO-900",
  title: "Support reply templates",
  url: "https://linear.app/x/issue/GRO-900",
  createdAt: "2026-07-17T09:00:00.000Z",
  updatedAt: "2026-07-17T10:00:00.000Z",
  priority: 2,
  state: { id: "s1", name: "In Progress", type: "started" },
  assignee: { id: "u-r", name: "Jordan", email: "jordan@acme.example" },
  creator: { id: "u-e", name: "Dane Foley", email: "dane@acme.example" },
  team: { id: "t1", name: "GRO", key: "GRO" },
};

/** one real @mention and one piece of named noise (a reaction), both unread */
const inbox: LinearNotificationNode[] = [
  {
    id: "n-mention",
    type: "issueMention",
    createdAt: "2026-07-17T10:00:00.000Z",
    readAt: null,
    title: "Dane mentioned you",
    actor: { id: "u-e", name: "Dane Foley", email: "dane@acme.example" },
    issue,
  } as unknown as LinearNotificationNode,
  {
    id: "n-reaction",
    type: "issueCommentReaction",
    createdAt: "2026-07-17T11:00:00.000Z",
    readAt: null,
    title: "Dana reacted to your comment",
    actor: { id: "u-dana", name: "Dana Ortiz", email: "dana@acme.example" },
    issue,
  } as unknown as LinearNotificationNode,
];

function fakeClient() {
  const writes: { id: string; readAt?: string }[] = [];
  const client: LinearClientLike = {
    async notifications() {
      return { nodes: inbox };
    },
    async issues() {
      return { nodes: [] };
    },
    async issue() {
      throw new Error("not used");
    },
    async notificationUpdate(id, input) {
      writes.push({ id, readAt: input.readAt });
      return { success: true };
    },
  };
  return { client, writes };
}

describe("default (no opt-in): the sweep writes nothing to Linear", () => {
  it("surfaces EVERY unread notification as a card and marks none read", async () => {
    const { client, writes } = fakeClient();
    const adapter = createLinearSourceWithClient(client, base);
    const res = await adapter.poll(null);

    // both notifications are cards, the reaction too, as a quiet one
    expect(res.inbox).toMatchObject({ unread: 2, surfaced: 2, cleaned: 0, stranded: 0 });
    const card = res.items.find((i) => i.sourceMeta.key === "GRO-900");
    expect(card).toBeDefined();
    // the strongest reason wins on the merged card
    expect(card!.sourceMeta.notificationReason).toBe("@mention by Dane Foley");
    expect(card!.sourceMeta.notificationIds).toEqual(["n-mention", "n-reaction"]);

    // and Linear was not touched: no dismissals, no acks handed to the pipeline
    expect(writes).toEqual([]);
    expect(res.dismissed).toBeUndefined();
    expect(res.cleared).toBeUndefined();
    expect("ackNotifications" in res).toBe(false);
  });

  it("a noise-only inbox still produces a card rather than a silent read-mark", async () => {
    const { client, writes } = fakeClient();
    const onlyNoise = { ...base };
    // the same client but with only the reaction unread
    const c2: LinearClientLike = { ...client, notifications: async () => ({ nodes: [inbox[1]] }) };
    const res = await createLinearSourceWithClient(c2, onlyNoise).poll(null);
    expect(res.inbox).toMatchObject({ unread: 1, surfaced: 1, cleaned: 0, stranded: 0 });
    expect(res.items).toHaveLength(1);
    expect(res.items[0].sourceMeta.notificationReason).toBe("Dana Ortiz: comment reaction");
    expect(writes).toEqual([]);
  });
});

describe("opted in: the noise is cleared, with an audit trail", () => {
  const owner: AdapterContext = { ...base, autoClear: { linear: true } };

  it("clears the noise in Linear with a named rule, and STILL does not ack the card's notification", async () => {
    const { client, writes } = fakeClient();
    const adapter = createLinearSourceWithClient(client, owner);
    const res = await adapter.poll(null);

    expect(res.inbox).toMatchObject({ unread: 2, surfaced: 1, cleaned: 1, stranded: 0 });
    // the reaction was dismissed during the sweep, with the rule for the audit log
    expect(writes.map((w) => w.id)).toEqual(["n-reaction"]);
    expect(res.dismissed).toBe(1);
    expect(res.cleared).toEqual([{ id: "n-reaction", rule: "noise_type:reaction", ref: "GRO-900" }]);
    // the @mention became a card and its notification stays UNREAD in Linear:
    // the person handles it here (Done) or there (the card clears here)
    expect("ackNotifications" in res).toBe(false);
    expect(writes.map((w) => w.id)).toEqual(["n-reaction"]);
  });

  it("an explicit false is the same as no flag", async () => {
    const { client, writes } = fakeClient();
    const res = await createLinearSourceWithClient(client, { ...base, autoClear: { linear: false } }).poll(null);
    expect(res.inbox).toMatchObject({ surfaced: 2, cleaned: 0 });
    expect(writes).toEqual([]);
  });
});

describe("describeNotifType", () => {
  it("turns Linear's camelCase into the words a quiet card shows", () => {
    expect(describeNotifType("issueCommentReaction")).toBe("comment reaction");
    expect(describeNotifType("issueThreadResolved")).toBe("thread resolved");
    expect(describeNotifType("projectAddedToView")).toBe("project added to view");
    expect(describeNotifType("")).toBe("update");
  });
});

/* The universal half: the pipeline hands the adapter the OPEN cards and asks
 * which ones the person already handled in Linear. The answer comes from the
 * notifications' own readAt, which is the person's and not ours. */
describe("checkHandled: read in Linear → handled", () => {
  const T = Date.parse("2026-07-17T10:00:00.000Z");
  const card = (id: string, ids: string[], createdAt = T) => ({
    id,
    kind: "issue_watch",
    ts: T,
    createdAt,
    sourceMeta: { notificationIds: ids },
  });
  function byIdClient(nodes: { id: string; readAt: string | null }[], opts: { honourFilter?: boolean } = {}) {
    const asked: unknown[] = [];
    const client: LinearClientLike = {
      async notifications(v) {
        asked.push(v?.filter);
        const wanted = (v?.filter as { id?: { in?: string[] } } | undefined)?.id?.in;
        const out = opts.honourFilter === false ? [] : nodes.filter((n) => !wanted || wanted.includes(n.id));
        return { nodes: out.map((n) => ({ ...n, type: "issueMention", createdAt: "2026-07-17T09:00:00.000Z" })) as unknown as LinearNotificationNode[] };
      },
      async issues() { return { nodes: [] }; },
      async issue() { throw new Error("not used"); },
    };
    return { client, asked };
  }

  it("a card whose notifications were all read later in Linear is handled", async () => {
    const { client, asked } = byIdClient([
      { id: "a", readAt: "2026-07-17T15:00:00.000Z" },
      { id: "b", readAt: "2026-07-17T16:00:00.000Z" },
    ]);
    const res = await createLinearSourceWithClient(client, base).checkHandled!([card("linear:i1", ["a", "b"])]);
    expect(res).toEqual([{ id: "linear:i1", evidence: "notification read in Linear" }]);
    expect(asked[0]).toEqual({ id: { in: ["a", "b"] } });
  });

  it("one unread notification keeps the card open", async () => {
    const { client } = byIdClient([
      { id: "a", readAt: "2026-07-17T15:00:00.000Z" },
      { id: "b", readAt: null },
    ]);
    expect(await createLinearSourceWithClient(client, base).checkHandled!([card("linear:i1", ["a", "b"])])).toEqual([]);
  });

  it("a readAt inside the card's first minutes is the app's own ack, not the person", async () => {
    // card stored at T, notification read at T+1min: that is what an app ack
    // looks like, and it must NOT count, or those cards all clear at once
    const { client } = byIdClient([{ id: "a", readAt: new Date(T + 60_000).toISOString() }]);
    expect(await createLinearSourceWithClient(client, base).checkHandled!([card("linear:i1", ["a"])])).toEqual([]);
    // read an hour later: the person
    const later = byIdClient([{ id: "a", readAt: new Date(T + 3_600_000).toISOString() }]);
    expect(await createLinearSourceWithClient(later.client, base).checkHandled!([card("linear:i1", ["a"])])).toHaveLength(1);
  });

  it("a notification Linear no longer returns counts as handled, but only when the query proved it can find ids", async () => {
    const { client } = byIdClient([{ id: "a", readAt: "2026-07-17T15:00:00.000Z" }]);
    const res = await createLinearSourceWithClient(client, base).checkHandled!([
      card("linear:i1", ["a"]),
      card("linear:i2", ["gone"]),
    ]);
    expect(res.map((r) => r.id).sort()).toEqual(["linear:i1", "linear:i2"]);
    expect(res.find((r) => r.id === "linear:i2")!.evidence).toMatch(/archived/);
    // a filter that returns nothing proves nothing: no card is touched
    const dead = byIdClient([{ id: "a", readAt: "2026-07-17T15:00:00.000Z" }], { honourFilter: false });
    expect(await createLinearSourceWithClient(dead.client, base).checkHandled!([card("linear:i1", ["a"]), card("linear:i2", ["gone"])])).toEqual([]);
  });

  it("cards without notification ids (triage/assigned lanes) are not its business", async () => {
    const { client, asked } = byIdClient([]);
    const res = await createLinearSourceWithClient(client, base).checkHandled!([
      { id: "linear:t1", kind: "issue_triage", ts: T, createdAt: T, sourceMeta: { key: "GRO-1" } },
    ]);
    expect(res).toEqual([]);
    expect(asked).toEqual([]); // no query spent
  });
});

describe("checkHandled: what a partial answer may and may not conclude", () => {
  const T = Date.parse("2026-07-17T10:00:00.000Z");
  const card = (id: string, ids: string[], kind = "issue_watch") => ({ id, kind, ts: T, createdAt: T, sourceMeta: { notificationIds: ids } });
  const read = (id: string) => ({ id, readAt: "2026-07-17T15:00:00.000Z", type: "issueMention", createdAt: "2026-07-17T09:00:00.000Z" }) as unknown as LinearNotificationNode;

  it("a failed page proves nothing: its cards stay open instead of reading as 'archived'", async () => {
    // 150 ids → two pages; the second one times out
    const ids = Array.from({ length: 150 }, (_, i) => `n${i}`);
    let call = 0;
    const client: LinearClientLike = {
      async notifications(v) {
        call++;
        if (call === 2) throw new Error("The operation was aborted due to timeout");
        const wanted = (v?.filter as { id: { in: string[] } }).id.in;
        return { nodes: wanted.map(read) };
      },
      async issues() { return { nodes: [] }; },
      async issue() { throw new Error("not used"); },
    };
    const cards = [
      card("linear:a", ["n0"]),
      card("linear:filler", ids.slice(1, 120)), // pushes the wanted set past one page
      card("linear:b", ["n120"]),
      card("linear:c", ["n5", "n130"]),
    ];
    const res = await createLinearSourceWithClient(client, base).checkHandled!(cards);
    // page 1 (n0..n99) answered → a resolves; filler, b and c touch the failed page 2
    expect(res.map((r) => r.id)).toEqual(["linear:a"]);
  });

  it("an assigned or triage card is never resolved by its notification being read", async () => {
    const client: LinearClientLike = {
      async notifications() { return { nodes: [read("n1")] }; },
      async issues() { return { nodes: [] }; },
      async issue() { throw new Error("not used"); },
    };
    const res = await createLinearSourceWithClient(client, base).checkHandled!([
      card("linear:mine", ["n1"], "issue_mine"),
      card("linear:triage", ["n1"], "issue_triage"),
      card("linear:watch", ["n1"], "issue_watch"),
    ]);
    expect(res.map((r) => r.id)).toEqual(["linear:watch"]);
  });
});
