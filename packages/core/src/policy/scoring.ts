import {
  isClosedStateType,
  type Band,
  type CanonicalItem,
  type Digest,
  type RuleSet,
  type Scored,
} from "../contracts";
import { anyIn, lower, personIn } from "../text";
import { invoiceDecision } from "./invoice";
import { isMuteImmune, muteKey, personSubject } from "./sender";

/* ============================================================
 * Policy engine. Deterministic scoring → bands.
 *
 * Boosts: VIP +35 · team +15..20 · bizdev +15 · question +10 ·
 * assigned +30 · @mention +40 · due soon +40 · overdue +50 ·
 * priority urgent/high +25/+15 · triage-needs-routing +35 ·
 * security +45 (always escalates, immune to mutes/auto).
 * Bands: ≥70 P0 · ≥40 P1 · else P2 · AUTO separate.
 * ============================================================ */

const HOUR_MS = 36e5;
/** "due soon" horizon. ONE constant for both consumers: scoreItem's +40 boost
 * and isFresh's stay-on-stage rule — edited apart they desynchronize scoring
 * from ageing, and a card scores "due soon" while ageing off the stage. */
export const DUE_SOON_MS = 36 * HOUR_MS;

/** End of the due DAY: Linear dueDate is a timeless "YYYY-MM-DD", and a task
 * due today is not overdue at 09:00. */
export function dueEndOfDayMs(dueDate: unknown): number {
  return new Date(String(dueDate) + "T23:59:59").getTime();
}

/** A project or channel this person named is worth about as much as a bizdev
 * word: enough to lift something out of the pile, not enough to outrank the
 * work that is already assigned to them. */
const FOCUS_BOOST = 12;
/** "This can wait" nudges, it does not hide: 12 points moves one band at most. */
const DEFER_PENALTY = 12;
/** An invoice waiting on the owner's approval. 25 takes a cold vendor address from 15
 * (P2, the bottom of the queue) to 40 (P1), without claiming the urgency of a
 * security incident. */
const INVOICE_BOOST = 25;
/** Signals that mean the item is this person's job. A defer word cannot touch
 * these, whatever the subject line says. */
const DEFER_IMMUNE = new Set([
  "security",
  // their own always-show person outranks their own parked topic: "anything
  // from Dane" beats "recruiting can wait" when Dane writes about recruiting
  "VIP",
  "assigned to you",
  "assigned",
  "@mention",
  "@mentions you",
  "overdue",
  "due soon",
  "needs routing",
  "CRM task assigned",
  // money waiting on this person's approval is their job even when its topic is parked:
  // defer "recruiting" must not demote "Invoice for recruiting services".
  // prefs.ts NEVER_DEFER already refuses to let defer lists NAME money topics;
  // this closes the co-occurrence path (a parked word next to an invoice ask).
  "invoice to approve",
]);

export function scoreItem(item: CanonicalItem, rules: RuleSet): Scored {
  let sc = 0;
  const why: string[] = [];
  let auto = false;

  const from = lower(item.from.name + " " + (item.from.email ?? ""));
  const text = lower(item.title + " " + item.body.snippet);
  /* A question mark that belongs to a SENTENCE, not to a URL. The "?" in a bare
   * link ("…/edit?pli=1&gid=0") is not somebody asking you something, and +10
   * for it would push a routine message up a band. */
  const hasQuestion = /\?/.test((item.body.snippet ?? "").replace(/https?:\/\/\S+/g, " "));
  const meta = item.sourceMeta as Record<string, unknown>;

  if (item.source === "gmail") {
    if (anyIn(from, rules.autoSenders) || anyIn(lower(item.title), rules.autoSubjects)) {
      auto = true;
      why.push("automated");
    } else {
      sc += 15;
      why.push("human email");
      const who = personSubject(item, rules);
      if (personIn(who, rules.vips)) {
        sc += 35;
        why.push("VIP");
      } else if (personIn(who, rules.team)) {
        sc += 20;
        why.push("team");
      }
      // words, not substrings: the partner "stand" is not "Sprint stand-up"
      if (personIn(text, rules.bizdevKeywords)) {
        sc += 15;
        why.push("bizdev");
      }
      if (hasQuestion) {
        sc += 10;
        why.push("question");
      }
    }
    if (anyIn(text, rules.securityKeywords)) {
      auto = false;
      sc += 45;
      why.push("security");
    }
    /* A money decision the owner owes. Like security, it escalates OUT of the
     * AUTO pile: a Stripe-style "amount due" invoice arrives from an automated
     * sender, and filing it away is how a large bill goes unseen. Worth less
     * than security — an unpaid invoice is a deadline, not an incident — but
     * enough to make P1 from a cold vendor address instead of a P2 sitting
     * under the newsletters. */
    if (invoiceDecision(item)) {
      // Lifting it out of the automated pile means scoring it as real mail, so
      // it gets the human-email baseline the AUTO branch skipped. Without this a
      // Stripe bill lands on 25 = P2, because its only points come from the
      // invoice signal itself.
      if (auto) sc += 15;
      auto = false;
      sc += INVOICE_BOOST;
      why.push("invoice to approve");
    }
  }

  if (item.source === "linear") {
    const statusType = String(meta.statusType ?? "");
    const priority = Number(meta.priority ?? 0);
    const closed = isClosedStateType(statusType);
    if (item.kind === "notification") {
      // a Linear notification with no issue behind it (pull-request review
      // request, project update, document mention) — scored by its reason,
      // same scale as issue_watch
      const w = String(meta.notifWeight ?? "watch");
      if (w === "mention") {
        sc += 40;
        why.push("@mention");
      } else if (w === "assign") {
        sc += 30;
        why.push("assigned");
      } else if (w === "comment") {
        sc += 16;
        why.push("needs your review");
      } else {
        sc += 6;
        why.push("FYI update");
      }
    } else if (closed) {
      // A closure is a decision to be AWARE of, not work to do — surface it
      // as a low-priority FYI (visible in Skim), never routing, never hidden.
      sc += 12;
      why.push("closed — FYI");
    } else if (item.kind === "issue_mine") {
      sc += 30;
      why.push("assigned to you");
      if (meta.dueDate) {
        const due = dueEndOfDayMs(meta.dueDate);
        if (due - Date.now() < 0) {
          sc += 50;
          why.push("overdue");
        } else if (due - Date.now() < DUE_SOON_MS) {
          sc += 40;
          why.push("due soon");
        }
      }
      if (priority === 1) {
        sc += 25;
        why.push("urgent");
      }
      if (priority === 2) {
        sc += 15;
        why.push("high");
      }
    } else if (item.kind === "issue_watch") {
      // surfaced by a Linear notification (awareness), scored by its reason
      const w = String(meta.notifWeight ?? "watch");
      if (w === "mention") {
        sc += 40;
        why.push("@mention");
      } else if (w === "due") {
        sc += 40;
        why.push("due soon");
      } else if (w === "assign") {
        sc += 30;
        why.push("assigned");
      } else if (w === "comment") {
        sc += 16;
        why.push("new comment");
      } else {
        sc += 6;
        why.push("FYI update");
      }
    } else {
      sc += 35;
      why.push("needs routing");
      if (priority === 1 || priority === 2) {
        sc += 15;
        why.push("high pri");
      }
    }
  }

  if (item.source === "slack") {
    if (item.kind === "mention") {
      sc += 40;
      why.push("@mentions you");
    } else if (item.kind === "broadcast") {
      // @here / @channel: the whole room, the owner included: below a DM or
      // the owner's own name, above ordinary channel chatter
      sc += 20;
      why.push("@here / @channel");
    } else if (item.kind === "thread") {
      // a reply in a thread the owner wrote in: usually the answer to their
      // question, or a follow-up on it, addressed to them, just without an @
      sc += 30;
      why.push("reply in your thread");
    } else {
      sc += 30;
      why.push("DM");
    }
    if (personIn(from, rules.vips)) {
      sc += 30;
      why.push("VIP");
    } else if (personIn(from, rules.team)) {
      sc += 15;
      why.push("team");
    }
    if (hasQuestion) {
      sc += 10;
      why.push("question");
    }
    if (anyIn(text, rules.securityKeywords)) {
      auto = false;
      sc += 45;
      why.push("security");
    }
  }


  /* ---- the personal layer (user_profiles.prefs, merged by applyUserPrefs) ----
   * What one teammate is driving is not an org rule, so their own projects,
   * channels and "this can wait" list act here and nowhere else. It can move an
   * item up or a little down. It can never file one away: nothing below sets
   * `auto`, and an item a person deferred still sits in their queue, one band
   * lower at most. */
  if (!auto) {
    if (anyIn(text, rules.focusKeywords)) {
      sc += FOCUS_BOOST;
      why.push("your focus");
    }
    if (item.source === "slack" && anyIn(lower(String(meta.channel ?? "")), rules.focusChannels)) {
      sc += FOCUS_BOOST;
      why.push("your channel");
    }
    // Work that is already ON this person outranks anything they said can
    // wait: an overdue ticket assigned to them is not "later" just because its
    // title mentions a topic they parked.
    const claimed = why.some((w) => DEFER_IMMUNE.has(w));
    if (!claimed && anyIn(text, rules.deferKeywords)) {
      sc = Math.max(sc - DEFER_PENALTY, 1);
      why.push("you said this can wait");
    }
  }

  // A mute silences a NOISY SENDER, not a queue. Linear triage cards and
  // issues assigned to the owner exist because the WORK needs them: muting
  // the person who happened to file them must not hide the queue.
  const muteImmune = isMuteImmune(item);
  const mk = muteKey(item);
  if ((rules.mutes[mk] ?? 0) >= 2 && !why.includes("security") && !muteImmune) {
    return {
      band: "AUTO",
      score: 0,
      why: ["muted by you ×" + rules.mutes[mk]],
    };
  }

  const score = Math.min(sc, 100);
  const band: Band = auto ? "AUTO" : score >= 70 ? "P0" : score >= 40 ? "P1" : "P2";
  return { band, score, why };
}

/** AI urgency can only RAISE the band: u=3 → P0, u=2 → min P1.
 *
 * It can also lift an item OUT of AUTO. The AUTO net is a sender/subject
 * heuristic ("automated"), and the model has now read the actual mail: when it
 * says something is pending, a pattern match must not keep it out of the feed.
 * `why` is required to make that distinction, because AUTO also means "the
 * owner muted this sender", which is their explicit decision and outranks any
 * model opinion. */
export function applyDigestUrgency(band: Band, digest: Digest | null, why?: string[]): Band {
  if (!digest) return band;
  if (band === "AUTO") {
    const automated = (why ?? []).includes("automated");
    if (!automated) return band; // muted by the owner, or not liftable
    if (digest.u >= 3) return "P0";
    if (digest.u === 2) return "P1";
    if (digest.u === 1 || digest.ask) return "P2";
    return band; // u=0 and nothing asked: genuinely nothing pending
  }
  if (digest.u >= 3) return "P0";
  if (digest.u === 2 && band === "P2") return "P1";
  return band;
}
