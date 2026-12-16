import type { CanonicalItem, Digest, RuleSet } from "../contracts";
import { anyIn, lower } from "../text";
import {
  CALENDAR_RSVP_MARKERS,
  CALENDAR_RSVP_SUBJECTS,
  NO_AUTO_READ_SUBJECTS,
  SAFE_NOISE_SENDERS,
  SAFE_NOISE_SUBJECTS,
} from "./auto-read-words";
import { inviteEnded } from "./invites";
import { invoiceDecision } from "./invoice";
import { judgeSaysNothingPending, judgeSaysPending, type JudgeSignals } from "./judge";
import { gmailClearVeto } from "./never-clear";
import { scoreItem } from "./scoring";

/** Positive identification of safe-to-silently-read Gmail noise (see the
 * design note at the top of auto-read-words.ts). Order matters: RSVP is allowed first (marker-gated, always
 * benign), then the veto floor, then the safe-noise allowlists. Anything not
 * positively named safe is NOT cleared by this path — but may still be
 * cleared by the model-verdict path in autoresolve, which reuses the same
 * veto floor. */
export function isGmailNoiseAutoReadable(item: CanonicalItem, rules: RuleSet): boolean {
  if (item.source !== "gmail") return false;
  const scored = scoreItem(item, rules);
  if (scored.band !== "AUTO" || !scored.why.includes("automated")) return false;
  const title = lower(item.title);
  const subject = lower(item.title + " " + (item.body.snippet ?? ""));
  const from = lower(item.from.name + " " + (item.from.email ?? ""));

  // (1) Genuine calendar RSVP echo — marker-gated, so it is definitively a
  // benign Google calendar notice (never carries security/action content).
  // Allowed first so a deny/guard token in an event title can't block it.
  if (anyIn(title, CALENDAR_RSVP_SUBJECTS) && anyIn(subject, CALENDAR_RSVP_MARKERS)) return true;

  // (2+3) the never-clear floor
  if (gmailClearVeto(item, rules)) return false;

  // (4) Positive safe-noise identification — a generic no-reply is NOT enough.
  if (anyIn(from, SAFE_NOISE_SENDERS)) return true;
  if (anyIn(title, SAFE_NOISE_SUBJECTS)) return true;
  return false;
}

/** Has the model READ this automated mail and judged that nothing is pending?
 * That is the signal that makes it safe to clear without a human looking, and
 * it is required on top of (never instead of) the deterministic guards in
 * isGmailNoiseAutoReadable. */
export function digestSaysNothingPending(digest: Digest | null): boolean {
  return !!digest && digest.u === 0 && !digest.ask;
}

/* ---------- the Gmail clear decision ----------
 * Which open Gmail card may be marked read in the real inbox and resolved.
 *
 * It is the most destructive decision the app makes on its own, so it is pure
 * and lives where tests can reach it. A personal "this can wait" word subtracts
 * 12 points, enough to move an ordinary human email from P1 (never cleared) to
 * P2 (cleared after a day): a preference meant to reorder a queue would make
 * mail disappear. The guard against that lives HERE, with the decision, not at
 * one call site. */

/** Why an email was cleared — or null for "leave it alone". */
export type ClearPath =
  | "named-noise"
  | "verdict-auto"
  | "judge-auto"
  | "aged-out"
  | "muted"
  | "expired-invite";

export interface ClearInputs {
  /** the model read THIS version of the item (digestHash === contentHash) */
  digestCurrent: boolean;
  digest: Digest | null;
  /** The judge's answers for THIS version, or null. Absent unless the
   * decision model is switched on — in shadow mode the answers are recorded
   * but never reach here, so nothing can disappear on an uncalibrated
   * threshold. */
  judge?: JudgeSignals | null;
  /** now, injected so the decision is testable */
  now: number;
}

/**
 * The whole decision, deterministic and pure.
 *
 * A person's OWN defer list is stripped before scoring: it may keep an email out
 * of the clearable band (their boosts still count) and can never push one into
 * it. Everything else — the veto floor, the model's verdict, the freshness
 * window — is unchanged.
 */
export function gmailClearPath(
  item: CanonicalItem,
  rules: RuleSet,
  { digestCurrent, digest, judge = null, now }: ClearInputs,
): ClearPath | null {
  const clearRules: RuleSet = { ...rules, deferKeywords: [] };

  // path 0: the owner's own verdict. Two "Not relevant" presses on a sender
  // mute it. A muted card no longer carries the "automated" tag every clearing
  // path below asks for, so without this path its email would stay unread in
  // Gmail forever. The owner's decision outranks any allowlist; the never-clear
  // floor still outranks it (a muted sender's login code or invoice stays
  // unread).
  const muted = scoreItem(item, clearRules).why.some((w) => w.startsWith("muted by you"));
  if (muted) return gmailClearVeto(item, clearRules) ? null : "muted";

  // path 0b: an invitation whose meeting is over. The invite veto exists
  // because an invite is a question (yes / no / another time); once the slot
  // has passed there is nothing left to answer, and "Updated invitation" for
  // last month's 1:1 is a notice, not a request. The event time comes from
  // Google's subject phrasing; without it the veto stays on. Backstop and
  // invoice guards still apply — never the person guards, since these come
  // from teammates by definition.
  if (item.sourceMeta.hasIcs === true && inviteEnded(item.title, item.ts, now)) {
    const backstopText = lower(item.title + " " + (item.body.snippet ?? "")).replace(
      /\bno action (?:is )?(?:needed|required)\b/g,
      " ",
    );
    if (
      !anyIn(backstopText, NO_AUTO_READ_SUBJECTS) &&
      !invoiceDecision(item) &&
      !anyIn(backstopText, clearRules.securityKeywords)
    ) {
      return "expired-invite";
    }
  }

  // path 1: named noise — the allowlist vouches, no verdict needed (a fresh
  // verdict, when present, still gets the final word; so does a judge that
  // says with certainty that something IS waiting)
  if (isGmailNoiseAutoReadable(item, clearRules)) {
    if (digestCurrent) return digestSaysNothingPending(digest) ? "named-noise" : null;
    return judgeSaysPending(judge) ? null : "named-noise";
  }

  /* paths 2+3 require a nothing-pending verdict on THIS version of the email,
   * and no deterministic veto over it.
   *
   * Two models can give that verdict. The brief wins where it exists. The judge
   * answers the same question faster and far cheaper, which is what lets the
   * whole automated pile be decided in one sweep instead of the few items a
   * budgeted LLM pass can afford — but only when every one of its signals
   * agrees (judgeSaysNothingPending), and never past the veto floor below. */
  const verdict: "digest" | "judge" | null = digestCurrent
    ? // a brief for THIS version exists: it read the whole text, so it decides
      // alone. The judge must never talk over an LLM that says something is
      // still pending.
      digestSaysNothingPending(digest)
      ? "digest"
      : null
    : judgeSaysNothingPending(judge)
      ? "judge"
      : null;
  if (!verdict) return null;
  if (gmailClearVeto(item, clearRules)) return null;

  const scored = scoreItem(item, clearRules);
  // path 2: AUTO-net mail (automated sender) — clear on the verdict alone
  if (scored.band === "AUTO" && scored.why.includes("automated")) {
    return verdict === "judge" ? "judge-auto" : "verdict-auto";
  }
  // path 3: mail that made a card (cold marketing from a human address): give
  // the owner the full freshness window on the stage first, then tidy
  if (scored.band === "P2" && item.ts < now - clearRules.freshHours * 36e5) return "aged-out";
  return null;
}
