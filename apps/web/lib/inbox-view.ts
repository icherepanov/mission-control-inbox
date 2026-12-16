import { compareFeedCards } from "@mission-control/core";
import type { FeedCard } from "@/lib/types";

/* ============================================================
 * What the inbox shows, as one pure, testable function of the feed.
 *
 * Open, not parked and not auto-filed cards make the list. Fresh ones (or
 * ones that just woke from Later) come first, each group in the core serving
 * order (Slack → Linear → email, then band, score, recency). Each card lands
 * in Needs you (only the owner can do it) or I'll handle (the assistant has
 * a plan), and a "needs me" verdict moves a card to Needs you until the rule
 * learns.
 * ============================================================ */

export type InboxSection = "me" | "approve";

export interface InboxView {
  /** Needs you */
  me: FeedCard[];
  /** I'll handle */
  approve: FeedCard[];
  /** the one order on screen: Needs you, then I'll handle. A/E, the next
   * card after a decision and D all walk this. */
  open: FeedCard[];
  /** Closed today (the feed returns done cards for 6 hours), newest first */
  handled: FeedCard[];
}

export function sectionOf(c: FeedCard, needsMe: ReadonlySet<string>): InboxSection {
  return needsMe.has(c.id) || c.proposal?.bucket !== "approve" ? "me" : "approve";
}

export function inboxView(cards: readonly FeedCard[], needsMe: ReadonlySet<string>, now = Date.now()): InboxView {
  const parked = (c: FeedCard) => !!c.snoozedUntil && c.snoozedUntil > now;
  const woke = (c: FeedCard) => !!c.snoozedUntil && c.snoozedUntil <= now;
  const fresh = (c: FeedCard) => c.fresh || woke(c);
  const live = cards.filter((c) => c.state !== "done" && !parked(c) && c.band !== "AUTO");
  const pile = [...live.filter(fresh).sort(compareFeedCards), ...live.filter((c) => !fresh(c)).sort(compareFeedCards)];
  const me: FeedCard[] = [];
  const approve: FeedCard[] = [];
  for (const c of pile) (sectionOf(c, needsMe) === "me" ? me : approve).push(c);
  return {
    me,
    approve,
    open: [...me, ...approve],
    handled: cards.filter((c) => c.state === "done").sort((a, b) => b.ts - a.ts),
  };
}
