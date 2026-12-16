import type { LinearUserRef } from "./types";

/* ---- notification triage: relevant → surface, noise → auto-dismiss ---- */

export const NOTIF_WEIGHT_RANK: Record<string, number> = {
  mention: 5,
  assign: 4,
  due: 4,
  comment: 3,
  watch: 1,
};

interface NotifClass {
  surface: boolean; // show it as a card
  autoRead: boolean; // mark it read in Linear (dismiss the noise)
  reason: string;
  weight: string;
  /** for autoRead branches: the named rule, written to the audit log with
   * every read-mark so a person can see why something was cleared */
  rule?: string;
}

/** "issueCommentReaction" → "comment reaction": the low-weight card a noise
 * notification becomes for a person who has NOT let the app clear their inbox. */
export function describeNotifType(type: string): string {
  const words = (type || "")
    .replace(/^issue/i, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .trim();
  return words || "update";
}

/** Notification types that carry no action BY DEFINITION, matched as a
 * substring of the lowercased type. Kept short and specific: everything not
 * named here surfaces as a card, so a type Linear adds next year is never
 * silently swallowed. */
const NOISE_NOTIF_TYPES = [
  "reaction", // someone reacted to your comment
  "threadresolved", // a comment thread was resolved
  "addedtoview", // an issue landed in a saved view
  "productannouncement", // Linear's own product news
  "welcomemessage",
];

/** Decide what to do with one Linear notification.
 *
 * INVARIANT: every unread notification ends up in exactly ONE of two states,
 * cleaned (marked read in Linear because it needs nothing) or surfaced as a
 * card here. `surface: false && autoRead: false` is a bug: it leaves the
 * notification unread in Linear AND invisible in the app. The sweep asserts
 * the partition, so every branch below must set one of the two. */
export function classifyNotification(opts: {
  type: string;
  actorName: string;
  isBot: boolean;
  issueClosed: boolean;
  /** owner is assignee OR creator/subscriber of the issue */
  ownerInvolved: boolean;
  /** owner is the ASSIGNEE, the one accountable for the work */
  ownerIsAssignee?: boolean;
  /** false for the non-issue types (pull request, project, document, customer
   * need…). They get a plain title/subtitle card instead of an issue card. */
  hasIssue?: boolean;
  /** the closure was a CANCELLATION rather than a completion */
  issueCanceled?: boolean;
  /** Linear's own one-line description: it carries the ADDRESSING for
   * review requests ("requested a review from you" vs "… from Reviewers") */
  subtitle?: string;
  /** the comment's own text names the owner by handle ("@alex") */
  namesOwner?: boolean;
  /** the issue sits in a triage state right now */
  issueInTriage?: boolean;
}): NotifClass {
  const t = (opts.type || "").toLowerCase();
  // integration-delivered notifications have no human actor at all, so a
  // reason must read naturally without a name ("Review requested")
  const named = opts.actorName && opts.actorName !== "?" ? opts.actorName : "";
  const who = named || "Someone";
  // Noise is NAMED, never inferred (same rule as the Gmail auto-read): each
  // entry is a type that carries no action by definition.
  // Deliberately NOT keyed on the notification's `isLinearActor` flag: Linear
  // sets that on anything its integrations deliver, including a GitHub
  // "requested a review from you", so it would silently clean real requests.
  if (opts.isBot || NOISE_NOTIF_TYPES.some((k) => t.includes(k))) {
    const rule = opts.isBot
      ? "bot_actor"
      : `noise_type:${NOISE_NOTIF_TYPES.find((k) => t.includes(k))}`;
    return { surface: false, autoRead: true, reason: "", weight: "watch", rule };
  }
  // A review requested from a GROUP ("Felix requested a review from Reviewers")
  // fans out to every member's inbox. It is not addressed to the owner
  // personally, and unless they are otherwise involved with the work it is
  // noise: clean it in Linear too. Linear writes the addressing into the
  // subtitle; a personal request reads "… from you", and any unknown phrasing
  // (or a missing subtitle) SURFACES, because losing a real review request
  // costs more than one extra card.
  if (
    /review/.test(t) &&
    !opts.ownerInvolved &&
    /requested a review from (?!you\b)/i.test(opts.subtitle ?? "")
  ) {
    return { surface: false, autoRead: true, reason: "", weight: "watch", rule: "group_review_request" };
  }
  /* Triage rotation. Linear tells everyone on the team's triage list when a
   * ticket enters Triage or is accepted, declined or marked duplicate there,
   * so this type can be a large share of an inbox. While the ticket is still
   * in Triage, whoever it is assigned to, the notice joins its routing card
   * (the triage lane lists every one of them) and stays unread in Linear until
   * the card is handled. Once the ticket has left Triage it needs nothing from
   * the owner and is cleaned in Linear. */
  if (t.startsWith("triageresponsibility")) {
    if (opts.issueInTriage) {
      return { surface: true, autoRead: false, reason: "In triage", weight: "watch" };
    }
    return { surface: false, autoRead: true, reason: "", weight: "watch", rule: "triage_left" };
  }
  /* A comment that names the owner ("@alex, please confirm") is addressed to
   * them even when Linear files it as a plain comment. Comments posted through
   * the API (an AI assistant's notes) carry the handle as text, which Linear
   * does not turn into a mention. Filed as a plain comment it would fall to the
   * sender's mute and be archived unseen; a mention is mute-immune. */
  if (opts.namesOwner && /comment/.test(t)) {
    return { surface: true, autoRead: false, reason: `@mention by ${who}`, weight: "mention" };
  }
  // non-issue notification: no issue to build an issue card from, but the
  // Notification interface always carries title/subtitle/url: surface that
  // rather than dropping it on the floor.
  if (opts.hasIssue === false) {
    if (/mention/.test(t)) {
      return { surface: true, autoRead: false, reason: `@mention by ${who}`, weight: "mention" };
    }
    if (/review/.test(t)) {
      return {
        surface: true,
        autoRead: false,
        reason: named ? `${named} requested your review` : "Review requested",
        weight: "comment",
      };
    }
    if (/assign/.test(t) && !/unassign/.test(t)) {
      return { surface: true, autoRead: false, reason: `Assigned to you by ${who}`, weight: "assign" };
    }
    if (/comment/.test(t)) {
      return { surface: true, autoRead: false, reason: `${who} commented`, weight: "comment" };
    }
    return { surface: true, autoRead: false, reason: `${who}: update`, weight: "watch" };
  }
  if (/mention/.test(t)) {
    return { surface: true, autoRead: false, reason: `@mention by ${who}`, weight: "mention" };
  }
  if (/assign/.test(t) && !/unassign/.test(t)) {
    return { surface: true, autoRead: false, reason: `Assigned to you by ${who}`, weight: "assign" };
  }
  if (/due/.test(t)) {
    return { surface: true, autoRead: false, reason: "Due soon", weight: "due" };
  }
  if (/comment/.test(t)) {
    return { surface: true, autoRead: false, reason: `${who} commented`, weight: "comment" };
  }
  if (/blocked/.test(t)) {
    return { surface: true, autoRead: false, reason: `${who}: blocked/unblocked`, weight: "comment" };
  }
  if (/status|state/.test(t)) {
    // A COMPLETED closure is a finished decision. If the work was ASSIGNED to
    // the owner, someone else closed their ticket: worth one card. If the
    // owner merely filed it or follows it, the outcome needs nothing from them
    // → clean it.
    // A CANCELLATION is different: someone rejected a request, and the person
    // who filed it is the one who needs to know, so it always surfaces.
    if (opts.issueClosed && !opts.issueCanceled && !opts.ownerIsAssignee) {
      return { surface: false, autoRead: true, reason: "", weight: "watch", rule: "completed_not_assignee" };
    }
    return {
      surface: true,
      autoRead: false,
      reason: `${who} changed status`,
      weight: opts.ownerInvolved ? "comment" : "watch",
    };
  }
  // unknown type → surface quietly, never auto-read (don't lose signal)
  return { surface: true, autoRead: false, reason: `${who}: update`, weight: "watch" };
}

/** Does this text address `handle` ("@alex", "@alex's", "@alex,")? Not
 * "@alexa", not an address like "x@alex.com". The handle is the owner's
 * email name; a Linear handle that differs from it ("@max7" for max@…) is
 * not matched, and never matched wrongly. */
export function namesHandle(body: string | null | undefined, handle: string): boolean {
  if (!body || !handle) return false;
  const h = handle.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\w@./-])@${h}(?![\\w-])`, "i").test(body);
}

export function isBotActor(u: LinearUserRef | undefined): boolean {
  const n = (u?.name || u?.displayName || "").toLowerCase();
  const e = (u?.email || "").toLowerCase();
  return !n && !e ? false : /bot|linear|automation|no-?reply/.test(n + " " + e);
}
