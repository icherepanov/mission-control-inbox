/* The learning record against a real Postgres: agreement per rule, "auto"
 * rows never counted, reasons tallied. Skipped when no database is reachable. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb, type Db } from "../src/client";
import * as t from "../src/schema";
import { recordReview, reviewStats } from "../src/reviews";

const USER = `rev-${Date.now()}-${process.pid}@test.invalid`;
let db: Db;
let reachable = false;
beforeAll(async () => {
  db = getDb();
  try {
    await db.select().from(t.proposalReviews).limit(1);
    reachable = true;
  } catch {
    reachable = false;
  }
});
afterAll(async () => {
  if (!reachable) return;
  await db.delete(t.proposalReviews).where(eq(t.proposalReviews.userId, USER));
  await db.delete(t.auditLog).where(eq(t.auditLog.userId, USER));
});

describe("reviewStats", () => {
  it("counts exact accepts per rule, tallies reasons, ignores rows no person answered", async () => {
    if (!reachable) return;
    const base = { userId: USER, source: "linear", proposed: { kind: "backlog" } };
    for (let i = 0; i < 3; i++) await recordReview(db, { ...base, itemId: `a${i}`, rule: "triage-subtask", verdict: "accept" });
    await recordReview(db, { ...base, itemId: "b", rule: "triage-owner-map", verdict: "reject", reason: "Wrong owner" });
    await recordReview(db, { ...base, itemId: "c", rule: "triage-owner-map", verdict: "edit", reason: "Wrong owner", final: { assignee: "Max" } });
    // not a human answer
    await db.insert(t.proposalReviews).values({ ...base, itemId: "d", rule: "triage-subtask", verdict: "auto" });
    const s = await reviewStats(db, USER);
    const sub = s.find((x) => x.rule === "triage-subtask")!;
    expect(sub).toMatchObject({ n: 3, accepted: 3, rate: 1 });
    const own = s.find((x) => x.rule === "triage-owner-map")!;
    expect(own).toMatchObject({ n: 2, accepted: 0, rate: 0 });
    expect(own.reasons).toEqual([{ reason: "Wrong owner", n: 2 }]);
    // the window keeps the newest reviews only
    expect((await reviewStats(db, USER, 2)).find((x) => x.rule === "triage-subtask")?.n).toBe(2);
  });

  it("a Not now is a postpone: no vote and no reason", async () => {
    if (!reachable) return;
    const base = { userId: USER, source: "linear", proposed: { kind: "route" }, rule: "triage-no-priority" };
    await recordReview(db, { ...base, itemId: "p1", verdict: "accept" });
    await recordReview(db, { ...base, itemId: "p2", verdict: "reject", reason: "Not now" });
    await recordReview(db, { ...base, itemId: "p3", verdict: "accept" });
    const r = (await reviewStats(db, USER)).find((x) => x.rule === "triage-no-priority")!;
    expect(r).toMatchObject({ n: 2, accepted: 2 });
    expect(r.reasons).toEqual([]);
  });
});

import { autoClearsSince, weekSummary } from "../src/reviews";

describe("weekSummary", () => {
  it("counts the week by verdict (and runs against the real driver)", async () => {
    if (!reachable) return;
    const w = await weekSummary(db, USER);
    expect(w.reviewed).toBeGreaterThanOrEqual(5);
    expect(w.autoShare).toBeGreaterThanOrEqual(0);
  });
  it("counts the noise the sync cleared by itself", async () => {
    if (!reachable) return;
    await db.insert(t.auditLog).values([
      { userId: USER, what: "gmail.auto_read", detail: { itemId: "gmail:1" } },
      { userId: USER, what: "gmail.auto_read", detail: { itemId: "gmail:2" } },
      { userId: USER, what: "linear.auto_read", detail: { itemId: "linear:notif:1" } },
      { userId: USER, what: "slack.conversation_read", detail: {} },
    ]);
    const w = await weekSummary(db, USER);
    expect(w.cleared).toMatchObject({ email: 2, linear: 1, total: 3 });
    expect(w.autoShare).toBeGreaterThan(0);
    // last week's clears are not this week's
    expect((await autoClearsSince(db, USER, new Date(Date.now() + 60_000))).total).toBe(0);
  });
  it("leaves a removed rule out of the list", async () => {
    if (!reachable) return;
    await recordReview(db, { userId: USER, itemId: "h", source: "linear", rule: "a-removed-rule", proposed: {}, verdict: "accept" });
    expect((await reviewStats(db, USER)).some((x) => x.rule === "a-removed-rule")).toBe(false);
  });
});
