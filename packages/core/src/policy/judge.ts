/* ============================================================
 * The judge (System One): how a calibrated decision model's
 * answers are allowed to change what the product does.
 *
 * A DIFFERENT contract from the LLM digest. The digest is prose
 * plus an urgency the model wrote as a side effect; these are
 * probabilities that mean what they say — 0.2 happens about a
 * fifth of the time — which is the only reason a threshold here
 * is meaningful at all. So every rule below is a threshold, and
 * the bar depends on the direction:
 *
 *   lifting a card into view is reversible  → 0.5 is enough
 *   clearing mail out of the inbox is not   → 0.9, and the
 *     deterministic veto floor still outranks it
 *
 * Pure and dependency-free on purpose: the client, the batching
 * and the storage live elsewhere, so these rules are testable
 * without a network or a database.
 * ============================================================ */

import type { Band, Digest } from "../contracts";

/** One item's answers, as stored. `hash` pins them to the exact content
 * that was judged — the same discipline digestHash enforces for briefs,
 * for the same reason: an answer about an older version of an email must
 * never clear the new one. */
export interface JudgeSignals {
  hash: string;
  ts: number;
  /** p(this needs the owner personally to act, answer or decide) */
  needsOwner: number;
  /** p(purely informational — nothing is pending for anyone) */
  nothingPending: number;
  /** p(routine automated notice: receipt, digest, newsletter, system mail) */
  routine: number;
  /** p(money, credentials, security, or a legal/contract consequence) */
  sensitive: number;
  /** urgency on the same 0-3 scale as Digest.u */
  u: 0 | 1 | 2 | 3;
  /** the model's confidence in that urgency level */
  uConf: number;
  /** which model answered — kept for the audit trail, not used in any rule */
  model?: string;
}

/** Act without a human. The documented ladder puts >0.9 here, and the
 * consequence scales the bar: this is the one used for anything that
 * removes something from sight. */
export const JUDGE_ACT = 0.9;
/** Enough to change what the owner SEES, never what disappears. */
export const JUDGE_CONFIRM = 0.5;

/** The complement of JUDGE_ACT: "confidently not". */
const NOT = 1 - JUDGE_ACT;

export function judgeCurrent(signals: JudgeSignals | null, contentHash: string): boolean {
  return !!signals && signals.hash === contentHash;
}

/**
 * Nothing is pending, said with enough certainty to act on.
 *
 * Deliberately narrower than digestSaysNothingPending: that one reads a
 * single field, this one requires the whole picture to agree — informational,
 * not for the owner, not urgent, and nothing sensitive in it. Anything less
 * leaves the email as a card.
 */
export function judgeSaysNothingPending(signals: JudgeSignals | null): boolean {
  if (!signals) return false;
  return (
    signals.nothingPending >= JUDGE_ACT &&
    signals.needsOwner <= NOT &&
    signals.sensitive <= NOT &&
    signals.u === 0
  );
}

/** The opposite verdict, equally confident: something IS waiting on the
 * owner. Used to hold back a clear the allowlist would otherwise wave
 * through — the same veto power a fresh brief already has. */
export function judgeSaysPending(signals: JudgeSignals | null): boolean {
  if (!signals) return false;
  if (signals.needsOwner >= JUDGE_ACT) return true;
  return signals.u >= 2 && signals.uConf >= JUDGE_ACT;
}

/**
 * Band from the judge's answers, for cards the LLM has not read.
 *
 * Mirrors applyDigestUrgency, including the rule that only "automated"
 * AUTO cards may be lifted: an AUTO card the owner muted stays muted
 * whatever any model thinks.
 */
export function applyJudgeUrgency(
  band: Band,
  signals: JudgeSignals | null,
  why?: string[],
): Band {
  if (!signals || signals.uConf < JUDGE_CONFIRM) return band;
  if (band === "AUTO") {
    if (!(why ?? []).includes("automated")) return band;
    if (signals.u >= 3) return "P0";
    if (signals.u === 2) return "P1";
    if (signals.u === 1 || signals.needsOwner >= JUDGE_CONFIRM) return "P2";
    return band;
  }
  if (signals.u >= 3) return "P0";
  if (signals.u === 2 && band === "P2") return "P1";
  return band;
}

/**
 * May this item skip its LLM brief?
 *
 * The brief costs a model call per item and exists to tell the owner what
 * something is about. For a routine notice that asks nothing of anybody
 * there is no brief worth writing, and the call is pure cost — this is
 * where most of the spend goes. Same 0.9 bar as clearing, because a card
 * with no brief is a degraded card.
 */
export function judgeSkipsDigest(signals: JudgeSignals | null): boolean {
  if (!signals) return false;
  return (
    signals.routine >= JUDGE_ACT &&
    signals.needsOwner <= NOT &&
    signals.u === 0 &&
    signals.nothingPending >= JUDGE_ACT &&
    // deliberately the same bar as clearing, including "nothing sensitive":
    // an unbriefed card that is also never cleared is the limbo pile the
    // triage exists to prevent, so the two decisions must not disagree
    signals.sensitive <= NOT
  );
}

/** Enrichment order: what the judge thinks is most urgent goes first, so a
 * run that hits its budget spends it on the right items. Confidence breaks
 * ties; an unjudged item sorts as if u=1 so it is never starved. */
export function judgePriority(signals: JudgeSignals | null): number {
  if (!signals) return 1;
  return signals.u + Math.min(signals.needsOwner, 0.99);
}

/** Shadow-mode comparison: what the judge would have done differently.
 * Reported per item so thresholds get calibrated against real traffic and
 * the owner's own decisions, not against the documentation. */
export type JudgeAgreement = "match" | "judge_higher" | "judge_lower" | "no_digest";

export function compareJudge(
  signals: JudgeSignals | null,
  digest: Digest | null,
): JudgeAgreement {
  if (!signals) return "no_digest";
  if (!digest) return "no_digest";
  const theirs = digest.u + (digest.ask ? 0.5 : 0);
  const ours = signals.u + (signals.needsOwner >= JUDGE_CONFIRM ? 0.5 : 0);
  if (Math.abs(ours - theirs) < 0.75) return "match";
  return ours > theirs ? "judge_higher" : "judge_lower";
}
