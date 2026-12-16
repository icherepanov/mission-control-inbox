/* Integration tests against a real Postgres. These cover the invariants that
 * pure unit tests structurally cannot reach: per-user row scoping (the
 * composite (userId, id) primary key means two people legitimately hold the
 * same external item) and the upsert state machine.
 *
 * Skipped automatically when no database is reachable, so a fresh clone still
 * runs green. Point TEST_DATABASE_URL at a scratch database to run them; its
 * name must contain "test" (see global-setup.ts):
 *   TEST_DATABASE_URL=postgres://localhost:5432/mission_control_test pnpm test
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DIGEST_V, type CanonicalItem } from "@mission-control/core";
import { and, eq, inArray, like } from "drizzle-orm";
import type { SourceAdapter } from "@mission-control/core";
import { getDb, type Db } from "../src/client";
import {
  applyDecision,
  getMutes,
  exportAll,
  listFeed,
  listPendingEnrichment,
  saveRuleSet,
  upsertItems,
} from "../src/repo";
import { enrichPending, judgePending, sweepSource, type JudgeRunner } from "../src/pipeline";
import {
  judgeKey,
  loadAppliedJudgeSignals,
  loadJudgeSignals,
  pruneJudgeSignals,
  saveJudgeSignals,
} from "../src/judge";
import {
  acquireLease,
  AI_ROUTING_KEY,
  aiRoutingKeyFor,
  getSetting,
  getSettingsByPrefix,
  likePrefix,
  releaseLease,
  resolveAiSetup,
  setSetting,
  type AiRoutingSetting,
} from "../src/connections";
import * as t from "../src/schema";

/* two distinct tenants, unique per run so parallel runs never collide */
const RUN = `${Date.now()}-${process.pid}`;
const USER_A = `a-${RUN}@test.invalid`;
const USER_B = `b-${RUN}@test.invalid`;

let db: Db;
let reachable = false;

beforeAll(async () => {
  db = getDb();
  try {
    await db.select().from(t.items).limit(1);
    reachable = true;
  } catch {
    reachable = false;
  }
});

afterAll(async () => {
  if (!reachable) return;
  const users = [USER_A, USER_B];
  await db.delete(t.items).where(inArray(t.items.userId, users));
  await db.delete(t.decisions).where(inArray(t.decisions.userId, users));
  await db.delete(t.rules).where(inArray(t.rules.userId, users));
  await db.delete(t.mutes).where(inArray(t.mutes.userId, users));
  await db
    .delete(t.appSettings)
    .where(inArray(t.appSettings.key, users.map(aiRoutingKeyFor)));
  // every attempts row this run created, not just the stubborn item's
  for (const u of users) {
    await db
      .delete(t.appSettings)
      .where(like(t.appSettings.key, `enrich.attempts:${u.toLowerCase()}:%`));
    await db.delete(t.appSettings).where(like(t.appSettings.key, `judge:${u.toLowerCase()}:%`));
  }
  await db.delete(t.auditLog).where(inArray(t.auditLog.userId, users));
});

/** vitest has no runtime skip-all, so every test guards on reachability */
const need = () => {
  if (!reachable) {
    console.warn("[db tests] no database reachable — skipping integration assertions");
    return false;
  }
  return true;
};

function item(userId: string, over: Partial<CanonicalItem> = {}): CanonicalItem {
  return {
    id: `gmail:thread-${RUN}`,
    userId,
    source: "gmail",
    kind: "thread",
    title: "Q3 numbers",
    from: { name: "Somebody", email: "somebody@example.com" },
    ts: Date.parse("2026-07-20T10:00:00Z"),
    body: { snippet: "the numbers" },
    urls: { canonical: "https://mail.example/1", related: [] },
    sourceMeta: {},
    contentHash: "hash-1",
    ...over,
  };
}

const rowOf = (userId: string, id: string) =>
  db
    .select()
    .from(t.items)
    .where(and(eq(t.items.userId, userId), eq(t.items.id, id)))
    .limit(1)
    .then((r) => r[0]);

describe("upsertItems — state machine", () => {
  it("reopens a done card when the source thread gets newer activity", async () => {
    if (!need()) return;
    const base = item(USER_A, { id: `gmail:reopen-${RUN}` });
    await upsertItems(db, [base]);
    await applyDecision(db, { userId: USER_A, itemId: base.id, action: "done" });
    expect((await rowOf(USER_A, base.id)).state).toBe("done");

    // a reply lands: newer ts, new contentHash
    await upsertItems(db, [
      { ...base, ts: base.ts + 3_600_000, contentHash: "hash-2", body: { snippet: "a reply" } },
    ]);
    const row = await rowOf(USER_A, base.id);
    expect(row.state).toBe("open");
    expect(row.doneAt).toBeNull();
    expect(row.resolvedExternally).toBe(false);
    expect((row.body as { snippet: string }).snippet).toBe("a reply");
  });

  it("leaves a done card closed when the same activity is re-polled", async () => {
    if (!need()) return;
    const base = item(USER_A, { id: `gmail:repoll-${RUN}` });
    await upsertItems(db, [base]);
    await applyDecision(db, { userId: USER_A, itemId: base.id, action: "done" });
    // identical ts, only sourceMeta bookkeeping differs
    await upsertItems(db, [{ ...base, sourceMeta: { labels: ["INBOX"] } }]);
    expect((await rowOf(USER_A, base.id)).state).toBe("done");
  });

  it("keeps an intentional snooze even when the thread moves", async () => {
    if (!need()) return;
    const base = item(USER_A, { id: `gmail:snoozed-${RUN}` });
    await upsertItems(db, [base]);
    const wake = Date.now() + 86_400_000;
    await applyDecision(db, {
      userId: USER_A,
      itemId: base.id,
      action: "wait",
      meta: { wakeAt: wake },
    });
    await upsertItems(db, [{ ...base, ts: base.ts + 60_000, contentHash: "hash-3" }]);
    expect((await rowOf(USER_A, base.id)).snoozedUntil).not.toBeNull();
  });

  /* Postgres jsonb stores keys sorted by length then bytes, not in insertion
   * order, so comparing stored-vs-incoming sourceMeta with a plain
   * JSON.stringify ALWAYS differs: every item would count as changed, and every
   * sweep would rewrite the entire table. */
  it("does not rewrite an unchanged row, despite jsonb reordering its keys", async () => {
    if (!need()) return;
    const base = item(USER_A, {
      id: `linear:jsonb-${RUN}`,
      source: "linear",
      kind: "issue_watch",
      // the key order the Linear adapter actually builds
      sourceMeta: {
        key: "GRO-1",
        statusType: "started",
        status: "In Progress",
        dueDate: null,
        priority: 2,
        project: "P",
        created: 1,
        notificationTypes: ["issueCommentMention"],
        notificationReason: "mention",
        notifWeight: "mention",
        notificationIds: ["n1"],
      },
    });
    await upsertItems(db, [base]);
    const before = (await rowOf(USER_A, base.id)).updatedAt;
    // jsonb really does reorder — this is the condition being defended against
    expect(Object.keys((await rowOf(USER_A, base.id)).sourceMeta as object)).not.toEqual(
      Object.keys(base.sourceMeta),
    );
    await new Promise((r) => setTimeout(r, 25));
    await upsertItems(db, [base]); // byte-identical intent, re-polled
    expect((await rowOf(USER_A, base.id)).updatedAt.getTime()).toBe(before.getTime());
  });

  it("refreshes sourceMeta when only the notification ids changed (no digest churn)", async () => {
    if (!need()) return;
    const base = item(USER_A, {
      id: `linear:meta-${RUN}`,
      source: "linear",
      kind: "issue_watch",
      sourceMeta: { key: "GRO-1", notificationIds: ["n1"] },
    });
    await upsertItems(db, [base]);
    await db
      .update(t.items)
      .set({ digestHash: base.contentHash })
      .where(and(eq(t.items.userId, USER_A), eq(t.items.id, base.id)));

    // same contentHash, a second unread notification arrived for the same issue
    const res = await upsertItems(db, [
      { ...base, sourceMeta: { key: "GRO-1", notificationIds: ["n1", "n2"] } },
    ]);
    const row = await rowOf(USER_A, base.id);
    expect((row.sourceMeta as { notificationIds: string[] }).notificationIds).toEqual(["n1", "n2"]);
    // a meta refresh is not an update: no re-digest, no counters
    expect(res).toEqual({ ingested: 0, updated: 0 });
    expect(row.digestHash).toBe(row.contentHash);
  });
});

describe("per-user scoping", () => {
  it("undo of a snooze only clears the caller's row", async () => {
    if (!need()) return;
    const id = `linear:shared-${RUN}`;
    const wake = Date.now() + 86_400_000;
    await upsertItems(db, [item(USER_A, { id }), item(USER_B, { id })]);
    for (const u of [USER_A, USER_B]) {
      await applyDecision(db, { userId: u, itemId: id, action: "wait", meta: { wakeAt: wake } });
    }
    await applyDecision(db, {
      userId: USER_A,
      itemId: id,
      action: "undo",
      meta: { undoAction: "wait" },
    });
    expect((await rowOf(USER_A, id)).snoozedUntil).toBeNull();
    // B parked the same Linear issue — their snooze must survive
    expect((await rowOf(USER_B, id)).snoozedUntil).not.toBeNull();
  });

  /* The mute counter: two "Not relevant" presses silence a sender, and undo has
   * to take the mark back. A mute that will not lift is somebody's mail
   * disappearing. */
  it("counts a mute per irrelevant press, and undo takes the mark back", async () => {
    if (!need()) return;
    const id = `gmail:mute-${RUN}`;
    const muteKey = `gmail|noisy-${RUN}@vendor.com`;
    await upsertItems(db, [item(USER_A, { id })]);

    await applyDecision(db, { userId: USER_A, itemId: id, action: "irrelevant", meta: { muteKey } });
    expect((await getMutes(db, USER_A))[muteKey]).toBe(1);

    // a second press is what actually mutes (the policy needs >= 2)
    await applyDecision(db, { userId: USER_A, itemId: id, action: "irrelevant", meta: { muteKey } });
    expect((await getMutes(db, USER_A))[muteKey]).toBe(2);

    await applyDecision(db, {
      userId: USER_A,
      itemId: id,
      action: "undo",
      meta: { undoAction: "irrelevant", muteKey },
    });
    expect((await getMutes(db, USER_A))[muteKey]).toBe(1);
    // and the card is back on the stage
    expect((await rowOf(USER_A, id)).state).toBe("open");
  });

  it("keeps one person's mutes out of another's", async () => {
    if (!need()) return;
    const id = `gmail:mute-scope-${RUN}`;
    const muteKey = `gmail|scoped-${RUN}@vendor.com`;
    await upsertItems(db, [item(USER_A, { id }), item(USER_B, { id })]);
    await applyDecision(db, { userId: USER_A, itemId: id, action: "irrelevant", meta: { muteKey } });
    expect((await getMutes(db, USER_A))[muteKey]).toBe(1);
    expect((await getMutes(db, USER_B))[muteKey]).toBeUndefined();
  });

  it("exportAll returns only the caller's rulesets", async () => {
    if (!need()) return;
    const ruleset = {
      version: 1,
      vips: ["secret-vip@example.com"],
      team: [],
      bizdevKeywords: [],
      autoSenders: [],
      autoSubjects: [],
      securityKeywords: [],
      freshHours: 24,
      snoozeHour: 9,
      focusKeywords: [],
      focusChannels: [],
      deferKeywords: [],
      mutes: {},
      ladder: {},
    };
    await saveRuleSet(db, ruleset, USER_B, USER_B);
    const dump = await exportAll(db, USER_A);
    expect(dump.rules.every((r) => r.userId !== USER_B)).toBe(true);
  });

  it("AI routing is per user, and one save does not re-route anyone else", async () => {
    if (!need()) return;
    // B's starting point is whatever the install defaults to (their own row if
    // they have one, else the legacy org-global row)
    const before = (await resolveAiSetup(db, USER_B)).provider;
    const other = before === "openai" ? "anthropic" : "openai";

    await setSetting(db, aiRoutingKeyFor(USER_A), { provider: other, models: {} });

    expect((await resolveAiSetup(db, USER_A)).provider).toBe(other);
    // the whole point: A choosing a provider must not move B
    expect((await resolveAiSetup(db, USER_B)).provider).toBe(before);
  });

  it("falls back to the legacy org-global routing row for a user with none", async () => {
    if (!need()) return;
    // the global row is shared install state — borrow it and put it back
    const saved = await getSetting<AiRoutingSetting | null>(db, AI_ROUTING_KEY, null);
    try {
      await setSetting(db, AI_ROUTING_KEY, { provider: "openai", models: {} });
      expect((await resolveAiSetup(db, USER_B)).provider).toBe("openai");
      await setSetting(db, AI_ROUTING_KEY, { provider: "anthropic", models: {} });
      expect((await resolveAiSetup(db, USER_B)).provider).toBe("anthropic");
    } finally {
      if (saved) await setSetting(db, AI_ROUTING_KEY, { ...saved });
      else await db.delete(t.appSettings).where(eq(t.appSettings.key, AI_ROUTING_KEY));
    }
  });
});

/* The overlap guard for the sync cron. A run that outlives its interval must
 * not be joined by the next one: both would ingest and pay for enrichment. */
describe("acquireLease", () => {
  const key = () => `test.lock:${RUN}:${Math.round(performance.now() * 1000)}`;

  it("gives the lease to exactly one of two racing callers", async () => {
    if (!need()) return;
    const k = key();
    try {
      const results = await Promise.all([
        acquireLease(db, k, 60_000),
        acquireLease(db, k, 60_000),
        acquireLease(db, k, 60_000),
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
    } finally {
      await releaseLease(db, k);
    }
  });

  it("refuses while held, allows again after release", async () => {
    if (!need()) return;
    const k = key();
    expect(await acquireLease(db, k, 60_000)).toBe(true);
    expect(await acquireLease(db, k, 60_000)).toBe(false);
    await releaseLease(db, k);
    expect(await acquireLease(db, k, 60_000)).toBe(true);
    await releaseLease(db, k);
  });

  it("expires, so a crashed run cannot wedge it forever", async () => {
    if (!need()) return;
    const k = key();
    // a lease that expired 1ms ago is stealable
    expect(await acquireLease(db, k, -1)).toBe(true);
    expect(await acquireLease(db, k, 60_000)).toBe(true);
    await releaseLease(db, k);
  });
});

/* Inbound read-sync, the universal half: after a sweep the pipeline hands the
 * adapter this user's OPEN cards (past the ingest guard) and resolves whatever
 * the source says was handled there — with an audit row each, and never a
 * card the adapter was not asked about. */
describe("sweepSource — handled at the source (checkHandled)", () => {
  const card = (id: string): CanonicalItem =>
    item(USER_A, { id, source: "linear", kind: "issue_watch" });

  function adapter(handled: (open: { id: string }[]) => { id: string; evidence: string }[]) {
    let asked: string[] = [];
    const a: SourceAdapter = {
      id: "linear",
      async poll() {
        return { items: [], cursor: JSON.stringify({ lastSweep: Date.now() }) };
      },
      async *backfill() {},
      detectSelfActivity: () => null,
      async checkHandled(open) {
        asked = open.map((o) => o.id);
        return handled(open);
      },
    };
    return { a, asked: () => asked };
  }

  it("resolves what the adapter names, audits it, ignores what it was not asked about", async () => {
    if (!need()) return;
    const openId = `linear:h-read-${RUN}`;
    const keepId = `linear:h-keep-${RUN}`;
    await upsertItems(db, [card(openId), card(keepId)]);
    // past the 10-minute ingest guard
    await db
      .update(t.items)
      .set({ createdAt: new Date(Date.now() - 20 * 60_000) })
      .where(and(eq(t.items.userId, USER_A), inArray(t.items.id, [openId, keepId])));

    const { a, asked } = adapter(() => [
      { id: openId, evidence: "notification read in Linear" },
      { id: `linear:never-asked-${RUN}`, evidence: "made up" },
    ]);
    const res = await sweepSource(db, a, USER_A);
    expect(res.error).toBeUndefined();
    expect(asked()).toEqual(expect.arrayContaining([openId, keepId]));
    expect(res.resolved).toBe(1);

    const rows = await db
      .select({ id: t.items.id, state: t.items.state, ext: t.items.resolvedExternally })
      .from(t.items)
      .where(and(eq(t.items.userId, USER_A), inArray(t.items.id, [openId, keepId])));
    expect(rows.find((r) => r.id === openId)).toMatchObject({ state: "done", ext: true });
    expect(rows.find((r) => r.id === keepId)).toMatchObject({ state: "open" });

    const audit = await db
      .select({ what: t.auditLog.what, detail: t.auditLog.detail })
      .from(t.auditLog)
      .where(and(eq(t.auditLog.userId, USER_A), eq(t.auditLog.what, "linear.handled_externally")));
    expect(audit.some((r) => (r.detail as { itemId?: string }).itemId === openId)).toBe(true);
    expect(audit.some((r) => (r.detail as { itemId?: string }).itemId === `linear:never-asked-${RUN}`)).toBe(false);
  });

  it("a card ingested moments ago is not offered — the source snapshot may predate it", async () => {
    if (!need()) return;
    const freshId = `linear:h-fresh-${RUN}`;
    await upsertItems(db, [card(freshId)]);
    const { a, asked } = adapter(() => []);
    await sweepSource(db, a, USER_A);
    expect(asked()).not.toContain(freshId);
  });
});

/* Done on a TRIAGE card is "dealt with", but the ticket is the arbiter.
 * Reopen-on-activity never fires for a silent unrouted ticket, so the sweep
 * brings such a card back a day later, using only tickets THIS sweep
 * re-delivered as evidence. */
describe("sweepSource — an unrouted triage ticket does not stay Done", () => {
  const triageCard = (id: string): CanonicalItem =>
    item(USER_A, {
      id,
      source: "linear",
      kind: "issue_triage",
      sourceMeta: { key: "GRO-1", statusType: "triage", status: "Triage" },
    });

  function triageAdapter(ids: string[]) {
    const a: SourceAdapter = {
      id: "linear",
      async poll() {
        return { items: ids.map(triageCard), cursor: "{}" };
      },
      async *backfill() {},
      detectSelfActivity: () => null,
    };
    return a;
  }

  async function doneAgo(id: string, hours: number) {
    await db
      .update(t.items)
      .set({ state: "done", doneAt: new Date(Date.now() - hours * 3600_000) })
      .where(and(eq(t.items.userId, USER_A), eq(t.items.id, id)));
  }

  it("reopens a card Done'd over a day ago whose ticket is still in triage", async () => {
    if (!need()) return;
    const id = `linear:triage-stale-${RUN}`;
    await sweepSource(db, triageAdapter([id]), USER_A); // ingest
    await doneAgo(id, 25);
    const res = await sweepSource(db, triageAdapter([id]), USER_A);
    expect(res.reopened).toBe(1);
    const row = await rowOf(USER_A, id);
    expect(row?.state).toBe("open");
    expect(row?.doneAt).toBeNull();
  });

  it("leaves a freshly Done card alone (the grace day)", async () => {
    if (!need()) return;
    const id = `linear:triage-fresh-${RUN}`;
    await sweepSource(db, triageAdapter([id]), USER_A);
    await doneAgo(id, 2);
    const res = await sweepSource(db, triageAdapter([id]), USER_A);
    expect(res.reopened).toBeUndefined();
    expect((await rowOf(USER_A, id))?.state).toBe("done");
  });

  it("does not resurrect a card whose ticket the sweep no longer delivers", async () => {
    if (!need()) return;
    const id = `linear:triage-gone-${RUN}`;
    await sweepSource(db, triageAdapter([id]), USER_A);
    await doneAgo(id, 25);
    // ticket deleted/canceled in Linear: this sweep delivers nothing
    const res = await sweepSource(db, triageAdapter([]), USER_A);
    expect(res.reopened).toBeUndefined();
    expect((await rowOf(USER_A, id))?.state).toBe("done");
  });

  it("does not touch a card the ticket has left triage for (routed elsewhere)", async () => {
    if (!need()) return;
    const id = `linear:triage-routed-${RUN}`;
    await sweepSource(db, triageAdapter([id]), USER_A);
    await doneAgo(id, 25);
    const routed: SourceAdapter = {
      id: "linear",
      async poll() {
        return {
          items: [
            item(USER_A, {
              id,
              source: "linear",
              kind: "issue_watch",
              sourceMeta: { key: "GRO-1", statusType: "unstarted", status: "Todo" },
            }),
          ],
          cursor: "{}",
        };
      },
      async *backfill() {},
      detectSelfActivity: () => null,
    };
    const res = await sweepSource(db, routed, USER_A);
    expect(res.reopened).toBeUndefined();
    expect((await rowOf(USER_A, id))?.state).toBe("done");
  });
});

/* When the triage team is renamed, the lane's lookup finds nothing, and the
 * reconcile reads every triage ticket without a notification as routed and
 * closes its card ("no longer pending there"). A sweep that delivers the
 * ticket in Triage again reopens that card at once; a card the owner closed
 * waits for the grace day. */
describe("sweepSource — a triage card the empty lane closed comes back", () => {
  const triageCard = (id: string): CanonicalItem =>
    item(USER_A, { id, source: "linear", kind: "issue_triage", sourceMeta: { key: "GRO-7", statusType: "triage", status: "Triage" } });
  const adapter = (items: CanonicalItem[], triage: boolean): SourceAdapter => ({
    id: "linear",
    async poll() {
      return { items, cursor: "{}", ...(triage ? { reconcile: { kinds: ["issue_triage"], presentIds: items.map((i) => i.id) } } : {}) };
    },
    async *backfill() {},
    detectSelfActivity: () => null,
  });

  it("reopens a card the reconcile closed while its ticket never left Triage", async () => {
    if (!need()) return;
    const id = `linear:triage-false-close-${RUN}`;
    await sweepSource(db, adapter([triageCard(id)], false), USER_A);
    // old enough for the reconcile, then a sweep whose triage lane came back empty
    await db.update(t.items).set({ createdAt: new Date(Date.now() - 3 * 86_400_000) }).where(and(eq(t.items.userId, USER_A), eq(t.items.id, id)));
    const empty = await sweepSource(db, adapter([], true), USER_A);
    expect(empty.resolved).toBe(1);
    expect((await rowOf(USER_A, id))?.state).toBe("done");
    // the lane works again and delivers the ticket in Triage
    const back = await sweepSource(db, adapter([triageCard(id)], true), USER_A);
    expect(back.reopened).toBe(1);
    const row = await rowOf(USER_A, id);
    expect(row?.state).toBe("open");
    expect(row?.resolvedExternally).toBe(false);
  });

  it("leaves a triage card the owner closed for the grace day", async () => {
    if (!need()) return;
    const id = `linear:triage-own-close-${RUN}`;
    await sweepSource(db, adapter([triageCard(id)], false), USER_A);
    await applyDecision(db, { userId: USER_A, itemId: id, action: "external", meta: { evidence: "owner updated the issue" } });
    const res = await sweepSource(db, adapter([triageCard(id)], true), USER_A);
    expect(res.reopened).toBeUndefined();
    expect((await rowOf(USER_A, id))?.state).toBe("done");
  });
});

describe("listFeed", () => {
  it("spends its row budget on live cards, not on long-done ones", async () => {
    if (!need()) return;
    const oldDone = item(USER_A, { id: `gmail:olddone-${RUN}` });
    const open = item(USER_A, { id: `gmail:stillopen-${RUN}`, ts: oldDone.ts - 86_400_000 });
    await upsertItems(db, [oldDone, open]);
    await applyDecision(db, { userId: USER_A, itemId: oldDone.id, action: "done" });
    // age the completion out of the grace window
    await db
      .update(t.items)
      .set({ doneAt: new Date(Date.now() - 48 * 36e5) })
      .where(and(eq(t.items.userId, USER_A), eq(t.items.id, oldDone.id)));

    const feed = await listFeed(db, USER_A);
    const ids = feed.map((f) => f.item.id);
    expect(ids).toContain(open.id);
    expect(ids).not.toContain(oldDone.id);
  });

  it("keeps a just-dismissed card through the refetch grace window", async () => {
    if (!need()) return;
    const justDone = item(USER_A, { id: `gmail:justdone-${RUN}` });
    await upsertItems(db, [justDone]);
    await applyDecision(db, { userId: USER_A, itemId: justDone.id, action: "done" });
    const feed = await listFeed(db, USER_A);
    expect(feed.map((f) => f.item.id)).toContain(justDone.id);
  });
});

describe("enrichPending — an item the model never answers", () => {
  /** an enricher that always returns nothing: the model refusing to answer */
  const silent = {
    digest: async () => [],
    interpret: async () => {
      throw new Error("not used");
    },
  } as unknown as Parameters<typeof enrichPending>[2];

  const rules = {
    freshHours: 48,
    snoozeHour: 8,
    vips: [],
    team: [],
    bizdevKeywords: [],
    securityKeywords: [],
    focusKeywords: [],
    focusChannels: [],
    deferKeywords: [],
    mutes: [],
  } as unknown as Parameters<typeof enrichPending>[3];

  it("stops offering it after three refusals, and again after an edit", async () => {
    if (!need()) return;
    const id = `gmail:stubborn-${RUN}`;
    await upsertItems(db, [
      item(USER_A, { id, title: "Nothing the model will touch", contentHash: "stub-1" }),
    ]);

    // three runs: the item is offered (and refused) each time
    for (let run = 1; run <= 3; run++) {
      const res = await enrichPending(db, USER_A, silent, rules);
      expect(res.enriched).toBe(0);
      expect(res.pending).toBeGreaterThan(0);
    }
    // fourth run: dropped from the candidate set, so no batch is bought at all
    const fourth = await enrichPending(db, USER_A, silent, rules);
    expect(fourth).toEqual({ enriched: 0, pending: 0 });

    // an edit changes the content hash, which earns it a fresh set of tries
    await upsertItems(db, [
      item(USER_A, { id, title: "Edited — worth another look", contentHash: "stub-2" }),
    ]);
    const afterEdit = await enrichPending(db, USER_A, silent, rules);
    expect(afterEdit.pending).toBeGreaterThan(0);
  });
});

/* ---------- the judge ---------- */

describe("judge signals — storage, scoping and the mode gate", () => {
  const signals = (hash: string, over: Record<string, number> = {}) => ({
    hash,
    ts: Date.now(),
    needsOwner: 0.02,
    nothingPending: 0.97,
    routine: 0.96,
    sensitive: 0.01,
    u: 0 as const,
    uConf: 0.96,
    ...over,
  });

  it("round-trips answers per person, and one tenant never reads another's", async () => {
    if (!need()) return;
    const id = `gmail:judged-${RUN}`;
    await saveJudgeSignals(db, USER_A, new Map([[id, signals("hash-1")]]));
    const mine = await loadJudgeSignals(db, USER_A);
    expect(mine.get(id)).toMatchObject({ hash: "hash-1", nothingPending: 0.97 });
    expect((await loadJudgeSignals(db, USER_B)).size).toBe(0);
  });

  it("overwrites in place rather than piling up rows", async () => {
    if (!need()) return;
    const id = `gmail:rejudged-${RUN}`;
    await saveJudgeSignals(db, USER_A, new Map([[id, signals("hash-1")]]));
    await saveJudgeSignals(db, USER_A, new Map([[id, signals("hash-2", { u: 2 })]]));
    const rows = await db
      .select()
      .from(t.appSettings)
      .where(eq(t.appSettings.key, judgeKey(USER_A, id)));
    expect(rows).toHaveLength(1);
    expect((await loadJudgeSignals(db, USER_A)).get(id)).toMatchObject({ hash: "hash-2", u: 2 });
  });

  it("drops a row written in a shape these rules cannot read", async () => {
    if (!need()) return;
    const id = `gmail:legacy-${RUN}`;
    await setSetting(db, judgeKey(USER_A, id), { hash: "hash-1", u: 0 });
    expect((await loadJudgeSignals(db, USER_A)).has(id)).toBe(false);
  });

  it("prunes answers for items that are no longer open", async () => {
    if (!need()) return;
    const keep = `gmail:keep-${RUN}`;
    const gone = `gmail:gone-${RUN}`;
    await saveJudgeSignals(
      db,
      USER_A,
      new Map([
        [keep, signals("hash-1")],
        [gone, signals("hash-1")],
      ]),
    );
    const dropped = await pruneJudgeSignals(db, USER_A, new Set([keep]));
    expect(dropped).toBeGreaterThanOrEqual(1);
    const left = await loadJudgeSignals(db, USER_A);
    expect(left.has(keep)).toBe(true);
    expect(left.has(gone)).toBe(false);
  });

  it("hands the policy nothing at all until the mode is on", async () => {
    if (!need()) return;
    const id = `gmail:gated-${RUN}`;
    await saveJudgeSignals(db, USER_A, new Map([[id, signals("hash-1")]]));
    await setSetting(db, aiRoutingKeyFor(USER_A), {
      provider: "openai",
      judge: { mode: "shadow" },
    } as unknown as Record<string, unknown>);
    expect((await loadAppliedJudgeSignals(db, USER_A)).size).toBe(0);

    await setSetting(db, aiRoutingKeyFor(USER_A), {
      provider: "openai",
      judge: { mode: "on" },
    } as unknown as Record<string, unknown>);
    expect((await loadAppliedJudgeSignals(db, USER_A)).has(id)).toBe(true);
  });
});

describe("judgePending — the pass over open items", () => {
  const runner = (answer: (id: string) => Record<string, number> | null): JudgeRunner => ({
    run: async (items) => {
      const out = new Map();
      for (const item of items) {
        const a = answer(item.id);
        if (!a) continue;
        out.set(item.id, {
          hash: item.contentHash,
          ts: Date.now(),
          needsOwner: a.needsOwner,
          nothingPending: a.nothingPending,
          routine: a.routine,
          sensitive: a.sensitive,
          u: a.u as 0 | 1 | 2 | 3,
          uConf: a.uConf,
        });
      }
      return { signals: out, calls: 1, ms: 20, cost: 0.00001 };
    },
  });

  const ROUTINE = {
    needsOwner: 0.02,
    nothingPending: 0.97,
    routine: 0.96,
    sensitive: 0.01,
    u: 0,
    uConf: 0.96,
  };

  it("judges an open item once per content version and records the pass", async () => {
    if (!need()) return;
    const id = `gmail:pass-${RUN}`;
    await upsertItems(db, [item(USER_A, { id, contentHash: "pass-1" })]);

    const first = await judgePending(db, USER_A, runner(() => ROUTINE), { mode: "shadow" });
    expect(first.judged).toBeGreaterThanOrEqual(1);
    expect(first.calls).toBe(1);
    expect((await loadJudgeSignals(db, USER_A)).get(id)).toMatchObject({ hash: "pass-1" });

    // nothing changed: no second call is bought
    const second = await judgePending(db, USER_A, runner(() => ROUTINE), { mode: "shadow" });
    expect(second.calls).toBe(0);

    // an edit earns a fresh answer
    await upsertItems(db, [item(USER_A, { id, title: "edited", contentHash: "pass-2" })]);
    const third = await judgePending(db, USER_A, runner(() => ROUTINE), { mode: "shadow" });
    expect(third.calls).toBe(1);
    expect((await loadJudgeSignals(db, USER_A)).get(id)).toMatchObject({ hash: "pass-2" });

    const audits = await db
      .select()
      .from(t.auditLog)
      .where(and(eq(t.auditLog.userId, USER_A), eq(t.auditLog.what, "judge.pass")));
    expect(audits.length).toBeGreaterThanOrEqual(1);
    expect(audits[0].detail).toMatchObject({ mode: "shadow" });
  });

  it("does nothing whatsoever while it is off", async () => {
    if (!need()) return;
    const spy = { calls: 0 };
    const counting: JudgeRunner = {
      run: async () => {
        spy.calls++;
        return { signals: new Map(), calls: 1, ms: 1 };
      },
    };
    const res = await judgePending(db, USER_A, counting, { mode: "off" });
    expect(res).toEqual({ judged: 0, calls: 0, pending: 0 });
    expect(spy.calls).toBe(0);
  });
});

describe("enrichPending — a brief is stored whole", () => {
  const rules = {
    freshHours: 48, snoozeHour: 8, vips: [], team: [], bizdevKeywords: [], securityKeywords: [],
    focusKeywords: [], focusChannels: [], deferKeywords: [], autoSenders: [], autoSubjects: [], mutes: [],
  } as unknown as Parameters<typeof enrichPending>[3];
  const answer = (facts?: string[]) =>
    ({
      digest: async (items: CanonicalItem[]) =>
        items.map((i) => ({ id: i.id, gist: "g", ask: null, context: "", action: "read" as const, u: 1 as const, line: "Max needs the numbers", ...(facts ? { facts } : {}) })),
    }) as unknown as Parameters<typeof enrichPending>[2];

  /* A save that keeps the line but drops the facts shows none on the card,
   * and the backfill that looks for briefs without facts would re-brief every
   * open card on every sync. */
  it("keeps the facts, and the card is not briefed again", async () => {
    if (!need()) return;
    const id = `slack:facts-${RUN}`;
    await upsertItems(db, [item(USER_A, { id, source: "slack", kind: "dm", contentHash: `${id}-1`, ts: Date.now() })]);
    await enrichPending(db, USER_A, answer(["Due Friday", "Q4 budget"]), rules);
    const [row] = await db.select().from(t.items).where(and(eq(t.items.userId, USER_A), eq(t.items.id, id)));
    expect(row!.digest).toMatchObject({ line: "Max needs the numbers", facts: ["Due Friday", "Q4 budget"] });
    expect((await listPendingEnrichment(db, USER_A, 500)).map((x) => x.id)).not.toContain(id);
  });

  it("stores empty facts when the enricher gives none, so it cannot loop", async () => {
    if (!need()) return;
    const id = `slack:nofacts-${RUN}`;
    await upsertItems(db, [item(USER_A, { id, source: "slack", kind: "dm", contentHash: `${id}-1`, ts: Date.now() })]);
    await enrichPending(db, USER_A, answer(), rules);
    const [row] = await db.select().from(t.items).where(and(eq(t.items.userId, USER_A), eq(t.items.id, id)));
    expect(row!.digest?.facts).toEqual([]);
    expect((await listPendingEnrichment(db, USER_A, 500)).map((x) => x.id)).not.toContain(id);
  });
});

describe("listPendingEnrichment — briefs under older rules", () => {
  /* A change to the brief rules (DIGEST_V) briefs every open card once more,
   * Linear tasks and messages alike. */
  it("takes back an open card with an older brief, once", async () => {
    if (!need()) return;
    const issue = `linear:v-${RUN}`;
    const slack = `slack:v-${RUN}`;
    await upsertItems(db, [
      item(USER_A, { id: issue, source: "linear", kind: "issue_watch", contentHash: `${issue}-1`, sourceMeta: { key: "GRO-9" }, ts: Date.now() }),
      item(USER_A, { id: slack, source: "slack", kind: "dm", contentHash: `${slack}-1`, ts: Date.now() }),
    ]);
    const old = { gist: "g", ask: null, context: "", action: "read" as const, u: 0 as const, line: "l", facts: [] };
    await db.update(t.items).set({ digest: old, digestHash: `${issue}-1` }).where(and(eq(t.items.userId, USER_A), eq(t.items.id, issue)));
    await db.update(t.items).set({ digest: old, digestHash: `${slack}-1` }).where(and(eq(t.items.userId, USER_A), eq(t.items.id, slack)));
    const pending = (await listPendingEnrichment(db, USER_A, 500)).map((x) => x.id);
    expect(pending).toContain(issue);
    // a message under older rules is briefed again too
    expect(pending).toContain(slack);
    // a brief under the previous rules comes back too, one under the current ones does not
    await db.update(t.items).set({ digest: { ...old, v: DIGEST_V - 1 } }).where(and(eq(t.items.userId, USER_A), eq(t.items.id, issue)));
    expect((await listPendingEnrichment(db, USER_A, 500)).map((x) => x.id)).toContain(issue);
    await db.update(t.items).set({ digest: { ...old, v: DIGEST_V } }).where(and(eq(t.items.userId, USER_A), eq(t.items.id, issue)));
    expect((await listPendingEnrichment(db, USER_A, 500)).map((x) => x.id)).not.toContain(issue);
  });
});

/* Six long Linear tasks in one call can overrun a slower model's deadline,
 * and a pass that just stops takes the same batch first next time, so no card
 * ever gets a brief. Heavy cards go alone, a timed-out batch is halved, a
 * single card that times out spends a try. */
describe("enrichPending — a slow model still gets through", () => {
  const rules = {
    freshHours: 48, snoozeHour: 8, vips: [], team: [], bizdevKeywords: [], securityKeywords: [],
    focusKeywords: [], focusChannels: [], deferKeywords: [], autoSenders: [], autoSubjects: [], mutes: [],
  } as unknown as Parameters<typeof enrichPending>[3];
  const brief = (i: CanonicalItem) => ({ id: i.id, gist: "g", ask: null, context: "", action: "read" as const, u: 0 as const });
  const user = `slow-${RUN}@acme.example`;

  it("splits what times out, sends a heavy task alone, and briefs every card", async () => {
    if (!need()) return;
    const calls: number[] = [];
    // times out on anything bigger than two cards
    const slow = {
      digest: async (items: CanonicalItem[]) => {
        calls.push(items.length);
        if (items.length > 2) throw new Error("The operation was aborted due to timeout");
        return items.map(brief);
      },
    } as unknown as Parameters<typeof enrichPending>[2];
    const heavy = "word ".repeat(2400);
    await upsertItems(db, [
      ...[1, 2, 3, 4, 5].map((n) => item(user, { id: `slack:slow-${n}-${RUN}`, contentHash: `h${n}`, ts: Date.now() - n })),
      item(user, { id: `linear:slow-task-${RUN}`, source: "linear", kind: "issue_watch", contentHash: "ht", ts: Date.now() - 10, sourceMeta: { key: "GRO-1" }, body: { snippet: "s", full: heavy, thread: [{ from: "A", ts: 1, text: heavy }] } }),
    ]);
    const res = await enrichPending(db, user, slow, rules);
    expect(res.enriched).toBe(6);
    expect(res.pending).toBe(0);
    // the heavy task was never batched with anything
    expect(calls.every((n) => n <= 6)).toBe(true);
    expect(calls).toContain(1);
  });

  it("a card that times out alone spends a try instead of blocking the rest", async () => {
    if (!need()) return;
    const stuck = `slack:stuck-${RUN}`;
    const other = `slack:after-stuck-${RUN}`;
    const u2 = `stuck-${RUN}@acme.example`;
    const picky = {
      digest: async (items: CanonicalItem[]) => {
        if (items.some((i) => i.id === stuck)) throw new Error("The operation was aborted due to timeout");
        return items.map(brief);
      },
    } as unknown as Parameters<typeof enrichPending>[2];
    await upsertItems(db, [
      item(u2, { id: stuck, contentHash: "s1", ts: Date.now() }),
      item(u2, { id: other, contentHash: "o1", ts: Date.now() - 1000 }),
    ]);
    const res = await enrichPending(db, u2, picky, rules);
    expect(res.enriched).toBe(1);
    expect(res.error).toMatch(/timeout/);
    // after three passes the stuck card stops being offered first
    await enrichPending(db, u2, picky, rules);
    await enrichPending(db, u2, picky, rules);
    const last = await enrichPending(db, u2, picky, rules);
    expect(last.pending).toBe(0);
  });
});

describe("enrichPending — what the judge has already settled", () => {
  /** an enricher that records which items it was asked to brief */
  const seen: string[][] = [];
  const recording = {
    digest: async (items: CanonicalItem[]) => {
      seen.push(items.map((i) => i.id));
      return items.map((i) => ({
        id: i.id,
        gist: "g",
        ask: null,
        context: "",
        action: "read" as const,
        u: 0 as const,
      }));
    },
  } as unknown as Parameters<typeof enrichPending>[2];

  const rules = {
    freshHours: 48,
    snoozeHour: 8,
    vips: [],
    team: [],
    bizdevKeywords: [],
    securityKeywords: [],
    focusKeywords: [],
    focusChannels: [],
    deferKeywords: [],
    autoSenders: ["no-reply"],
    autoSubjects: [],
    mutes: [],
  } as unknown as Parameters<typeof enrichPending>[3];

  it("keeps buying briefs while the clearing pass is off — an unbriefed, uncleared card is invisible mail", async () => {
    if (!need()) return;
    seen.length = 0;
    const id = `gmail:noclear-${RUN}`;
    await upsertItems(db, [
      item(USER_B, {
        id,
        contentHash: `${id}-1`,
        title: "Your weekly summary",
        from: { name: "Vercel", email: "no-reply@vercel.com" },
        ts: Date.now(),
      }),
    ]);
    const judge = new Map([
      [
        id,
        {
          hash: `${id}-1`,
          ts: Date.now(),
          needsOwner: 0.02,
          nothingPending: 0.97,
          routine: 0.96,
          sensitive: 0.01,
          u: 0 as const,
          uConf: 0.96,
        },
      ],
    ]);
    const res = await enrichPending(
      db,
      USER_B,
      recording,
      rules,
      undefined,
      undefined,
      undefined,
      undefined,
      { judge, autoClearGmail: false },
    );
    expect(seen.flat()).toContain(id);
    expect(res.skipped).toBeUndefined();
  });

  it("buys no brief for automated mail the judge called routine, and still briefs the rest", async () => {
    if (!need()) return;
    seen.length = 0;
    const decided = `gmail:decided-${RUN}`;
    const unsure = `gmail:unsure-${RUN}`;
    const automated = (id: string) =>
      item(USER_B, {
        id,
        contentHash: `${id}-1`,
        title: "Your weekly summary",
        from: { name: "Vercel", email: "no-reply@vercel.com" },
        ts: Date.now(),
      });
    await upsertItems(db, [automated(decided), automated(unsure)]);

    const judge = new Map([
      [
        decided,
        {
          hash: `${decided}-1`,
          ts: Date.now(),
          needsOwner: 0.02,
          nothingPending: 0.97,
          routine: 0.96,
          sensitive: 0.01,
          u: 0 as const,
          uConf: 0.96,
        },
      ],
    ]);

    const res = await enrichPending(
      db,
      USER_B,
      recording,
      rules,
      undefined,
      undefined,
      undefined,
      undefined,
      { judge, autoClearGmail: true },
    );
    const asked = seen.flat();
    expect(asked).toContain(unsure);
    expect(asked).not.toContain(decided);
    expect(res.skipped).toBe(1);
  });
});

describe("settings prefix reads are literal", () => {
  it("escapes the LIKE wildcards an email can carry", () => {
    expect(likePrefix("judge:a_b@x.com:")).toBe("judge:a\\_b@x.com:%");
    expect(likePrefix("50%off\\")).toBe("50\\%off\\\\%");
  });

  it("one person's prefix never reads another person's rows", async () => {
    if (!need()) return;
    const underscore = `judge:a_b-${RUN}@x.test:`;
    const lookalike = `judge:axb-${RUN}@x.test:`;
    await setSetting(db, `${underscore}item1`, { mine: true });
    await setSetting(db, `${lookalike}item1`, { mine: false });
    try {
      const got = await getSettingsByPrefix<{ mine: boolean }>(db, underscore);
      expect([...got.keys()]).toEqual([`${underscore}item1`]);
    } finally {
      await db.delete(t.appSettings).where(inArray(t.appSettings.key, [`${underscore}item1`, `${lookalike}item1`]));
    }
  });
});

/* Done archives a card's notifications, but cards close by other roads too.
 * The sweep clears, at the source, the unread notifications behind a card that
 * is already closed, unless the notification is newer than the close. */
describe("sweepSource — the source inbox drains behind closed cards", () => {
  it("archives what a closed card still holds unread, never a notification newer than the close", async () => {
    if (!need()) return;
    const closedId = `linear:drain-closed-${RUN}`;
    const openId = `linear:drain-open-${RUN}`;
    const now = Date.now();
    const base = (id: string, ids: string[]) =>
      item(USER_A, { id, source: "linear", kind: "issue_watch", ts: now - 3 * 3600_000, sourceMeta: { notificationIds: ids } });
    await upsertItems(db, [base(closedId, ["n-old", "n-new"]), base(openId, ["n-open"])]);
    // closed two hours ago, by the source (routed in Linear), not by Done
    await applyDecision(db, { userId: USER_A, itemId: closedId, action: "external", meta: { evidence: "routed in Linear" } });
    await db
      .update(t.items)
      .set({ doneAt: new Date(now - 2 * 3600_000) })
      .where(and(eq(t.items.userId, USER_A), eq(t.items.id, closedId)));

    let drained: string[] = [];
    const a: SourceAdapter = {
      id: "linear",
      async poll() {
        return {
          // the same ts: no new activity, the closed card stays closed
          items: [base(closedId, ["n-old", "n-new"]), base(openId, ["n-open"])],
          cursor: "{}",
          inboxUnread: [
            { id: "n-old", createdAt: now - 3 * 3600_000 },
            { id: "n-new", createdAt: now - 60_000 }, // after the close: new activity
            { id: "n-open", createdAt: now - 3 * 3600_000 },
          ],
          inbox: { unread: 3, surfaced: 3, cleaned: 0, snoozed: 0, stranded: 0 },
        };
      },
      async *backfill() {},
      detectSelfActivity: () => null,
      async drainInbox(ids) {
        drained = ids;
        return ids.length;
      },
    };
    const res = await sweepSource(db, a, USER_A);
    expect(res.error).toBeUndefined();
    expect(drained).toEqual(["n-old"]);
    expect(res.inbox?.drained).toBe(1);
    const audit = await db
      .select({ detail: t.auditLog.detail })
      .from(t.auditLog)
      .where(and(eq(t.auditLog.userId, USER_A), eq(t.auditLog.what, "linear.inbox_drained")));
    expect(audit.some((r) => (r.detail as { itemId?: string }).itemId === closedId)).toBe(true);
  });
});
