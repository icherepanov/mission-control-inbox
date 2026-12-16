import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { Db } from "./client";
import * as t from "./schema";

/* ============================================================
 * What the assistant did for the owner, and who closed what.
 *
 * The assistant clears mail and Linear noise and moves tickets every few
 * minutes, and the owner must be able to see that. Everything it does is
 * already in audit_log, one row per card; this reads it back by day, and
 * reads the decision behind each closed card.
 * ============================================================ */

/** The assistant's own actions, as audit_log names them, and what each one
 * means to the owner. Approved plans are the owner's decisions, not listed. */
export const ASSISTANT_ACTIONS: Record<string, AssistantKind> = {
  "gmail.auto_read": "email",
  "linear.auto_read": "linear",
  "linear.triage_groomed": "backlog",
  // nothing writes it now; kept so an old row still reads
  "assistant.autopilot": "rule",
};
export type AssistantKind = "email" | "linear" | "backlog" | "rule";

export interface ActivityCounts {
  email: number;
  linear: number;
  backlog: number;
  rule: number;
  total: number;
}

export interface AssistantAction {
  at: number;
  kind: AssistantKind;
  itemId: string | null;
  title: string | null;
  source: string | null;
  url: string | null;
  /** why it did it, in its own words (the rule or the evidence) */
  why: string | null;
  /** the card is closed now (false once the owner undid it) */
  closed: boolean;
}

/** The clearing rules in plain words: autoresolve.ts names the card-level
 * ones, the Linear sweep the notification-level ones. A raw name
 * ("bot_actor") means nothing on the page. */
const WHY: Record<string, string> = {
  named_noise: "routine notification",
  model_nothing_pending: "read it, nothing pending",
  judge_nothing_pending: "routine, nothing pending",
  aged_out_nothing_pending: "nothing pending for a day",
  muted_sender: "a sender you muted",
  invite_expired: "the meeting is over",
  auto_pile: "noise, nothing for you",
  bot_actor: "a bot's update",
  completed_not_assignee: "a ticket you filed was finished",
  group_review_request: "a review asked of a whole team",
  noise: "routine notification",
  "noise_type:reaction": "a reaction",
  "noise_type:threadresolved": "a thread was resolved",
  "noise_type:addedtoview": "added to a saved view",
  "noise_type:productannouncement": "Linear's own news",
  "noise_type:welcomemessage": "Linear's welcome message",
};

/** A rule in plain words; an unknown one reads as plain routine, never as code. */
export function whyWords(rule: string): string {
  return WHY[rule] ?? (rule.startsWith("noise_type:") ? "routine notification" : rule.replace(/_/g, " "));
}

const empty = (): ActivityCounts => ({ email: 0, linear: 0, backlog: 0, rule: 0, total: 0 });

/** Counts per kind for [from, to). */
export async function assistantCounts(db: Db, userId: string, from: Date, to?: Date): Promise<ActivityCounts> {
  const rows = await db
    .select({ what: t.auditLog.what, n: sql<number>`count(*)::int` })
    .from(t.auditLog)
    .where(
      and(
        eq(t.auditLog.userId, userId.toLowerCase()),
        inArray(t.auditLog.what, Object.keys(ASSISTANT_ACTIONS)),
        gte(t.auditLog.createdAt, from),
        ...(to ? [lt(t.auditLog.createdAt, to)] : []),
      ),
    )
    .groupBy(t.auditLog.what);
  const out = empty();
  for (const r of rows) {
    const kind = ASSISTANT_ACTIONS[r.what];
    if (!kind) continue;
    out[kind] += r.n;
    out.total += r.n;
  }
  return out;
}

/** Every assistant action since `from`, newest first, with the card it
 * touched. */
export async function assistantActions(db: Db, userId: string, from: Date, limit = 300): Promise<AssistantAction[]> {
  const uid = userId.toLowerCase();
  const rows = await db
    .select({ what: t.auditLog.what, detail: t.auditLog.detail, at: t.auditLog.createdAt })
    .from(t.auditLog)
    .where(and(eq(t.auditLog.userId, uid), inArray(t.auditLog.what, Object.keys(ASSISTANT_ACTIONS)), gte(t.auditLog.createdAt, from)))
    .orderBy(desc(t.auditLog.createdAt), desc(t.auditLog.id))
    .limit(limit);
  const itemIdOf = (d: Record<string, unknown>) =>
    typeof d.itemId === "string" ? d.itemId : typeof d.issueId === "string" ? `linear:${d.issueId}` : null;
  const ids = [...new Set(rows.map((r) => itemIdOf(r.detail)).filter((x): x is string => !!x))];
  const items = ids.length
    ? await db
        .select({ id: t.items.id, title: t.items.title, source: t.items.source, urls: t.items.urls, state: t.items.state, digest: t.items.digest })
        .from(t.items)
        .where(and(eq(t.items.userId, uid), inArray(t.items.id, ids)))
    : [];
  const byId = new Map(items.map((i) => [i.id, i]));
  return rows.map((r) => {
    const id = itemIdOf(r.detail);
    const it = id ? byId.get(id) : undefined;
    const d = r.detail;
    const why = typeof d.reason === "string" ? d.reason : typeof d.rule === "string" ? whyWords(d.rule) : null;
    return {
      at: r.at.getTime(),
      kind: ASSISTANT_ACTIONS[r.what]!,
      itemId: id,
      // a notification cleared before it became a card names its ticket in `ref`
      title: it?.digest?.line ?? it?.title ?? (typeof d.issue === "string" ? d.issue : typeof d.ref === "string" ? d.ref : null),
      source: it?.source ?? null,
      url: it?.urls?.canonical ?? null,
      why,
      closed: it ? it.state === "done" : true,
    };
  });
}

export type ClosedBy = "assistant" | "you" | "source";

/** Who closed each card, from the newest decision behind it: the assistant
 * (an auto-clear, a groom move, an approved plan), the owner here in the
 * app, or the source (someone, the owner included, handled it there). */
export async function closedBy(db: Db, userId: string, itemIds: string[]): Promise<Map<string, { by: ClosedBy; why: string | null }>> {
  const out = new Map<string, { by: ClosedBy; why: string | null }>();
  if (!itemIds.length) return out;
  const rows = await db
    .selectDistinctOn([t.decisions.itemId], { itemId: t.decisions.itemId, action: t.decisions.action, meta: t.decisions.meta })
    .from(t.decisions)
    .where(and(eq(t.decisions.userId, userId), inArray(t.decisions.itemId, itemIds)))
    .orderBy(t.decisions.itemId, desc(t.decisions.id));
  for (const r of rows) out.set(r.itemId, classifyClose(r.action, r.meta));
  return out;
}

/** The pure half of closedBy, tested. */
export function classifyClose(action: string, meta: Record<string, unknown>): { by: ClosedBy; why: string | null } {
  const evidence = typeof meta.evidence === "string" ? meta.evidence : "";
  if (/^auto:/.test(evidence) || /^moved to /i.test(evidence)) return { by: "assistant", why: evidence.replace(/^auto:\s*/, "") };
  if (/^assistant:/.test(evidence)) return { by: "assistant", why: evidence.replace(/^assistant:\s*/, "") };
  if (/^handled by you/.test(evidence)) return { by: "you", why: "you did it in the source" };
  if (action === "external") return { by: "source", why: evidence || null };
  return { by: "you", why: null };
}
