import type { Msg } from "@mission-control/core";
import type { FeedCard } from "@/lib/types";

/* ============================================================
 * What is new for the viewer, and when to say so. A row knows whether its
 * latest version was seen, a seen row that is not waiting on the viewer
 * steps back, the tab title counts what is new in Needs you, and a
 * notification fires once when a card in Needs you turns new. Pure, so it is
 * tested (test/attention.test.ts).
 * ============================================================ */

/** something happened on the card after the viewer last looked at it */
export function isUnseen(c: FeedCard): boolean {
  return c.seenTs !== undefined && c.ts > c.seenTs;
}

/** how far a card's time may run past the viewer's own newest message and
 * still be their activity (Linear stamps the issue a moment after the comment) */
const OWN_ACTIVITY_MS = 2 * 60_000;

/** The version of a card the viewer has seen: their mark (or the map's start),
 * and the card's own version when its newest message is theirs. Their reply in
 * Slack or a comment in Linear moves the card's time; that is not news. */
export function seenTsFor(c: Pick<FeedCard, "ts" | "thread" | "transcript">, mark: number): number {
  let newest: Msg | null = null;
  for (const m of [...(c.thread ?? []), ...(c.transcript ?? [])]) if (!newest || m.ts > newest.ts) newest = m;
  return newest?.me && newest.ts >= c.ts - OWN_ACTIVITY_MS ? Math.max(mark, c.ts) : mark;
}

/** the tab title: "(3) Mission Control" while three cards in Needs you are new */
export function tabTitle(n: number): string {
  return n > 0 ? `(${n}) Mission Control` : "Mission Control";
}

/** the newest unseen card in Needs you (Q, and the toast's Open) */
export function newestUnseen(me: readonly FeedCard[]): FeedCard | null {
  let best: FeedCard | null = null;
  for (const c of me) if (isUnseen(c) && (!best || c.ts > best.ts)) best = c;
  return best;
}

/**
 * Which Needs-you cards to announce now. `said` holds every new card already
 * announced, with the version announced; null means nothing has loaded yet,
 * and that first look is the silent baseline: what is already there when the
 * app opens is not news. A card is announced once per version, so a new reply
 * on it is news again; the card on screen right now (`skipId`) is never
 * announced, only remembered.
 */
export function toAnnounce(
  said: ReadonlyMap<string, number> | null,
  me: readonly FeedCard[],
  skipId: string | null,
): { announce: FeedCard[]; said: Map<string, number> } {
  const unseen = me.filter(isUnseen);
  const next = new Map(unseen.map((c) => [c.id, c.ts]));
  if (!said) return { announce: [], said: next };
  return { announce: unseen.filter((c) => c.id !== skipId && said.get(c.id) !== c.ts), said: next };
}

/** How to announce it, per device (notification permission is per browser
 * too). Off by default: the title count is always there. */
export type NotifyMode = "off" | "on" | "sound" | "both";

export const NOTIFY_MODES: readonly NotifyMode[] = ["off", "on", "sound", "both"];

export const NOTIFY_LABEL: Record<NotifyMode, string> = {
  off: "Off",
  on: "On",
  sound: "Sound only",
  both: "On, with sound",
};

/** a popup: the system notification when the tab is in the background, a toast here */
export function wantsPopup(m: NotifyMode): boolean {
  return m === "on" || m === "both";
}

export function wantsSound(m: NotifyMode): boolean {
  return m === "sound" || m === "both";
}

export function nextNotifyMode(m: NotifyMode): NotifyMode {
  return NOTIFY_MODES[(NOTIFY_MODES.indexOf(m) + 1) % NOTIFY_MODES.length];
}

export function parseNotifyMode(v: string | null): NotifyMode {
  return NOTIFY_MODES.includes(v as NotifyMode) ? (v as NotifyMode) : "off";
}
