import { agreement, isLiveRule, POSTPONE_REASON, type Verdict } from "@mission-control/core";
import { and, eq, gte, inArray, ne, sql } from "drizzle-orm";
import type { Db } from "./client";
import * as t from "./schema";

/* The assistant's learning record (proposal_reviews). One row per review of
 * a proposal by the owner. A row with verdict "auto" is not a human answer
 * and never counts as agreement. */

export interface ReviewInput {
  userId: string;
  itemId: string;
  source: string;
  rule: string;
  proposed: Record<string, unknown>;
  verdict: Verdict;
  reason?: string | null;
  final?: Record<string, unknown> | null;
  features?: Record<string, unknown>;
  dwellMs?: number | null;
}

export async function recordReview(db: Db, r: ReviewInput): Promise<void> {
  await db.insert(t.proposalReviews).values({
    userId: r.userId.toLowerCase(),
    itemId: r.itemId,
    source: r.source,
    rule: r.rule,
    proposed: r.proposed,
    verdict: r.verdict,
    reason: r.reason ?? null,
    final: r.final ?? null,
    features: r.features ?? {},
    dwellMs: r.dwellMs ?? null,
  });
}

export interface RuleStats {
  rule: string;
  n: number;
  accepted: number;
  rate: number | null;
  /** the owner's most common reasons for a no */
  reasons: { reason: string; n: number }[];
}

/** a "Not now" is a postpone, not a vote (POSTPONE_REASON) */
const notPostponed = sql`${t.proposalReviews.reason} is distinct from ${POSTPONE_REASON}`;

/** Agreement per rule over the last 100 human reviews, newest window.
 * Postgres keeps only each rule's newest `window` reviews, so a feed load
 * never ships thousands of rows to use 100 per rule. */
export async function reviewStats(db: Db, userId: string, window = 100): Promise<RuleStats[]> {
  const uid = userId.toLowerCase();
  const ranked = db
    .select({
      id: t.proposalReviews.id,
      rule: t.proposalReviews.rule,
      verdict: t.proposalReviews.verdict,
      reason: t.proposalReviews.reason,
      rn: sql<number>`row_number() over (partition by ${t.proposalReviews.rule} order by ${t.proposalReviews.id} desc)`.as("rn"),
    })
    .from(t.proposalReviews)
    .where(and(eq(t.proposalReviews.userId, uid), ne(t.proposalReviews.verdict, "auto"), notPostponed))
    .as("ranked");
  const rows = await db
    .select({ rule: ranked.rule, verdict: ranked.verdict, reason: ranked.reason })
    .from(ranked)
    .where(sql`${ranked.rn} <= ${window}`)
    .orderBy(ranked.id);
  const byRule = new Map<string, { v: Verdict[]; reasons: Map<string, number> }>();
  // rows come oldest first, which is the order agreement() wants
  for (const r of rows) {
    const e = byRule.get(r.rule) ?? { v: [] as Verdict[], reasons: new Map<string, number>() };
    e.v.push(r.verdict as Verdict);
    if (r.verdict !== "accept" && r.reason) e.reasons.set(r.reason, (e.reasons.get(r.reason) ?? 0) + 1);
    byRule.set(r.rule, e);
  }
  return [...byRule.entries()]
    .filter(([rule]) => isLiveRule(rule))
    .map(([rule, e]) => ({
      rule,
      ...agreement(e.v, window),
      reasons: [...e.reasons.entries()].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n).slice(0, 5),
    }));
}

/** The email and Linear noise the sync clears on its own, as audit_log
 * names it (one row per card). */
export const AUTO_CLEAR_AUDITS = ["gmail.auto_read", "linear.auto_read"] as const;

/** Cards the app closed by itself since a moment: noise cleared on every
 * sync. */
export async function autoClearsSince(db: Db, userId: string, since: Date) {
  const uid = userId.toLowerCase();
  const rows = await db
    .select({ what: t.auditLog.what, n: sql<number>`count(*)::int` })
    .from(t.auditLog)
    .where(and(eq(t.auditLog.userId, uid), inArray(t.auditLog.what, [...AUTO_CLEAR_AUDITS]), gte(t.auditLog.createdAt, since)))
    .groupBy(t.auditLog.what);
  const by = Object.fromEntries(rows.map((r) => [r.what, r.n])) as Record<string, number>;
  const email = by["gmail.auto_read"] ?? 0;
  const linear = by["linear.auto_read"] ?? 0;
  return { email, linear, total: email + linear };
}

/** The week in one line: how much the assistant did alone, how much the owner
 * reviewed, and how often they agreed. The number that should grow every week. */
export async function weekSummary(db: Db, userId: string, now = Date.now()) {
  const since = new Date(now - 7 * 86_400_000);
  const cleared = await autoClearsSince(db, userId, since);
  const rows = await db
    .select({ verdict: t.proposalReviews.verdict, n: sql<number>`count(*)::int` })
    .from(t.proposalReviews)
    .where(and(eq(t.proposalReviews.userId, userId.toLowerCase()), gte(t.proposalReviews.createdAt, since), notPostponed))
    .groupBy(t.proposalReviews.verdict);
  const by = Object.fromEntries(rows.map((r) => [r.verdict, r.n])) as Record<string, number>;
  const accept = by.accept ?? 0;
  const edit = by.edit ?? 0;
  const reject = by.reject ?? 0;
  const reviewed = accept + edit + reject;
  // "without you" is everything the app closed by itself on every sync
  const alone = cleared.total;
  return {
    cleared,
    reviewed,
    accept,
    edit,
    reject,
    autoShare: alone + reviewed ? alone / (alone + reviewed) : 0,
  };
}
