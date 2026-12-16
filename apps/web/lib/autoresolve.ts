import {
  applyDigestUrgency,
  applyJudgeUrgency,
  defaultPolicy,
  gmailClearPath,
  judgeCurrent,
  type JudgeSignals,
  type RuleSet,
} from "@mission-control/core";
import type { InstanceConfig } from "@mission-control/config";
import {
  applyDecision,
  audit,
  getDb,
  loadAppliedJudgeSignals,
  rowToCanonical,
  schema,
  type ResolvedCredentials,
  type UserProfile,
} from "@mission-control/db";
import { and, eq } from "drizzle-orm";
import {
  loadCredentials,
  loadRules,
  resolveUserContext,
  sourceStatus,
  userAdapterContext,
  userAutoClear,
} from "./services";

/** What a sync pass has already read; either pass reads whatever is missing
 * (a manual call has nothing). */
export interface KnownContext {
  creds?: ResolvedCredentials;
  cfg?: InstanceConfig;
  profile?: UserProfile | null;
  rules?: RuleSet;
  /** the judge's applied answers: empty unless its mode is "on" */
  judged?: Map<string, JudgeSignals>;
}

async function contextFor(db: ReturnType<typeof getDb>, userId: string, known?: KnownContext) {
  const uc =
    known?.cfg && known.profile !== undefined ? { cfg: known.cfg, profile: known.profile } : await resolveUserContext(db, userId);
  const [rules, judged] = await Promise.all([
    known?.rules ?? loadRules(userId, uc.cfg, uc.profile),
    /* The judge's verdicts, and ONLY when it is switched on: in shadow mode
     * this returns nothing, so an uncalibrated threshold can never clear
     * anything. The never-clear floor outranks it either way. */
    known?.judged ?? loadAppliedJudgeSignals(db, userId).catch(() => new Map<string, JudgeSignals>()),
  ]);
  return { ...uc, rules, judged };
}

/* ============================================================
 * Decisive email triage. Every open Gmail card ends up in ONE of two
 * states, never a limbo pile: cleared (marked read in Gmail and
 * resolved) or a card in the feed.
 *
 * Three independent ways to earn "cleared":
 *   1. NAMED noise — the deterministic allowlist in core
 *      (isGmailNoiseAutoReadable): calendar RSVPs, notification bots,
 *      receipts, renewals, newsletters. No model needed.
 *   2. AUTO-net mail the model READ and found nothing pending (u=0, no
 *      ask), unless the deterministic veto floor (gmailClearVeto)
 *      objects. THIS is what clears the billing summaries, ToS updates
 *      and renewal reminders no allowlist can enumerate. Requiring the
 *      full allowlist here would leave them unread forever with no
 *      card: the exact limbo this module exists to prevent.
 *   2b. AUTO-net mail the JUDGE read and found routine with nothing
 *      pending, at high confidence on every one of its five signals.
 *      Same verdict as 2, reached in ~300ms for a fraction of a cent, so
 *      the whole automated pile is decided in one sweep instead of the
 *      twelve items a budgeted LLM pass can afford. Off unless the judge
 *      is switched on, and under the same veto floor.
 *   3. A NON-automated email (cold marketing from a human address) that
 *      sat on the stage a full freshness window, that the model read and
 *      judged nothing-pending, and that no veto protects. The owner had
 *      a chance to see it; the AI tidies what was left.
 * The veto floor outranks all three: a login code, invoice, fraud alert,
 * signature request, or anything from a VIP/team/bizdev counterpart is
 * never silently swallowed, whatever the model says.
 *
 * Anything not cleared is lifted out of the AUTO net by
 * applyDigestUrgency and becomes a real card. Best-effort: a mark-read
 * hiccup (e.g. a missing gmail.modify scope) never blocks the resolve.
 * ============================================================ */
export async function autoReadGmailNoise(
  db: ReturnType<typeof getDb>,
  userId: string,
  known?: KnownContext,
): Promise<number> {
  const creds = known?.creds ?? (await loadCredentials(db, userId));
  if (!sourceStatus(creds).gmail) return 0;
  // OPT-IN per source: this runs only for a person whose "auto-clear" switch
  // for Gmail is on. Off means nothing here runs: no mark-read, no local
  // resolve, every email is a card.
  const { profile, rules, judged } = await contextFor(db, userId, known);
  if (!userAutoClear(profile).gmail) return 0;

  const rows = await db
    .select()
    .from(schema.items)
    .where(
      and(
        eq(schema.items.userId, userId),
        eq(schema.items.source, "gmail"),
        eq(schema.items.state, "open"),
      ),
    );

  // The decision itself lives in core (gmailClearPath) so it can be tested
  // without a database. This function's job is the rows and the side effects.
  const now = Date.now();
  /* Parse and score each row ONCE: the result picks the targets and feeds the
   * count in the log, and this runs on every cron tick and manual sync. */
  const parsed = rows.map((row) => {
    const item = rowToCanonical(row);
    const digest = row.digest ?? null;
    const signals = judged.get(row.id) ?? null;
    const judge = judgeCurrent(signals, row.contentHash) ? signals : null;
    return {
      row,
      digest,
      judge,
      scored: defaultPolicy.score(item, rules),
      clear: gmailClearPath(item, rules, {
        digestCurrent: row.digestHash === row.contentHash,
        digest,
        judge,
        now,
      }),
    };
  });

  const targets = parsed.filter((p) => p.clear).map((p) => ({ row: p.row, clear: p.clear! }));

  // a card the model says is pending must not sit in the AUTO pile — it belongs
  // in the feed, which applyDigestUrgency does. Count them for the log so the
  // split between "cleared" and "promoted" is visible.
  const promoted = parsed.filter(
    ({ scored, digest, judge }) =>
      scored.band === "AUTO" &&
      applyJudgeUrgency(
        applyDigestUrgency(scored.band, digest, scored.why),
        judge,
        scored.why,
      ) !== "AUTO",
  ).length;

  // no audit row for a tick that cleared nothing: `promoted` is a per-tick
  // count of cards lifted out of the AUTO net, non-zero on almost every sweep,
  // and a row for each would bury the Activity page
  if (!targets.length) return 0;

  const { markThreadRead } = await import("@mission-control/adapter-gmail");
  const ctx = await userAdapterContext(db, userId, creds);

  const RULE: Record<string, { rule: string; evidence: string }> = {
    "named-noise": { rule: "named_noise", evidence: "auto: routine notification (auto-read)" },
    "verdict-auto": { rule: "model_nothing_pending", evidence: "auto: read by the AI, nothing pending (auto-read)" },
    "judge-auto": {
      rule: "judge_nothing_pending",
      evidence: "auto: judged routine with nothing pending, high confidence (auto-read)",
    },
    "aged-out": { rule: "aged_out_nothing_pending", evidence: "auto: nothing pending, sat a full day on the stage (auto-read)" },
    muted: { rule: "muted_sender", evidence: "auto: sender muted by you (auto-read)" },
    "expired-invite": { rule: "invite_expired", evidence: "auto: calendar invite whose meeting is over (auto-read)" },
  };
  let handled = 0;
  for (const { row, clear } of targets) {
    const { rule, evidence } = RULE[clear] ?? RULE["named-noise"];
    try {
      await markThreadRead(ctx, row.id.replace(/^gmail:/, ""));
    } catch {
      /* keep going — resolving locally still declutters the feed */
    }
    await applyDecision(db, {
      userId,
      itemId: row.id,
      action: "external",
      meta: { evidence },
    });
    // one audit row per external read-mark: source, item, rule
    await audit(db, userId, "gmail.auto_read", { source: "gmail", itemId: row.id, rule });
    handled++;
  }
  if (handled) {
    await audit(db, userId, "gmail.triage", { cleared: handled, promoted });
  }
  return handled;
}

/* ============================================================
 * The Linear counterpart: a notification the app judged not worth a card
 * leaves Linear's inbox too.
 *
 * The model: read every notification, make cards of the ones that matter,
 * mark the rest read, so Linear's inbox is at 0. Named noise is already
 * archived at the source by the sweep. What is left is the AUTO pile:
 * notifications that surfaced as cards but that the policy files away (a
 * muted person, a bare status change, "you were subscribed"). Without this
 * pass they are hidden here and unread in Linear forever.
 *
 * Same gate as every source write: the person's Linear auto-clear switch.
 * Same verdict as the feed: the band after the brief and the judge, so a
 * card the brief lifted out of AUTO is never cleared. Triage and assigned
 * cards are never AUTO-cleared whatever they score — those need a person.
 * ============================================================ */
const LINEAR_NEVER_AUTO = new Set(["issue_triage", "issue_mine"]);

export async function autoClearLinearNoise(
  db: ReturnType<typeof getDb>,
  userId: string,
  known?: KnownContext,
): Promise<number> {
  const creds = known?.creds ?? (await loadCredentials(db, userId));
  if (!sourceStatus(creds).linear) return 0;
  const { profile, rules, judged } = await contextFor(db, userId, known);
  if (!userAutoClear(profile).linear) return 0;
  const rows = await db
    .select()
    .from(schema.items)
    .where(and(eq(schema.items.userId, userId), eq(schema.items.source, "linear"), eq(schema.items.state, "open")));
  const now = Date.now();
  const targets = rows.filter((row) => {
    if (LINEAR_NEVER_AUTO.has(row.kind)) return false;
    // a card parked on Wait is the person's own call
    if (row.snoozedUntil && row.snoozedUntil.getTime() > now) return false;
    const scored = defaultPolicy.score(rowToCanonical(row), rules);
    if (scored.band !== "AUTO") return false;
    const signals = judged.get(row.id) ?? null;
    const judge = judgeCurrent(signals, row.contentHash) ? signals : null;
    return applyJudgeUrgency(applyDigestUrgency(scored.band, row.digest ?? null, scored.why), judge, scored.why) === "AUTO";
  });
  if (!targets.length) return 0;
  const { archiveNotifications } = await import("@mission-control/adapter-linear");
  const ctx = await userAdapterContext(db, userId, creds);
  let handled = 0;
  for (const row of targets) {
    const meta = (row.sourceMeta ?? {}) as { notificationIds?: unknown };
    const ids = Array.isArray(meta.notificationIds)
      ? meta.notificationIds.filter((x): x is string => typeof x === "string")
      : row.id.startsWith("linear:notif:")
        ? [row.id.slice("linear:notif:".length)]
        : [];
    if (ids.length) {
      try {
        await archiveNotifications(ctx, ids);
      } catch {
        /* resolving here still declutters; the drain retries the archive */
      }
    }
    await applyDecision(db, {
      userId,
      itemId: row.id,
      action: "external",
      meta: { evidence: "auto: filed as not needing you, cleared in Linear" },
    });
    await audit(db, userId, "linear.auto_read", { source: "linear", itemId: row.id, rule: "auto_pile", notificationIds: ids });
    handled++;
  }
  return handled;
}
