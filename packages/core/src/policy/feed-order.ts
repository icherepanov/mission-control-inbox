/* ---------- feed ordering ---------- */

/** The channel pecking order: Slack is where a team talks live, so it
 * outranks everything; Linear's queue next; email last. This is
 * the PRIMARY feed sort key — urgency bands order cards only within their
 * channel, and the band stays visible on the card either way. */
export const SOURCE_RANK: Record<string, number> = {
  slack: 0,
  linear: 1,
  gmail: 2,
};

export function sourceRank(source: string): number {
  return SOURCE_RANK[source] ?? 9;
}

export interface OrderableCard {
  source: string;
  band: string;
  score: number;
  ts: number;
}

const BAND_ORDER: Record<string, number> = { P0: 0, P1: 1, P2: 2 };

/** The stage's order: channel first (slack → linear → gmail), then urgency
 * band, then score, then recency. Pure, so the exact order is pinned by
 * tests instead of living inside a component. */
export function compareFeedCards(a: OrderableCard, b: OrderableCard): number {
  return (
    sourceRank(a.source) - sourceRank(b.source) ||
    (BAND_ORDER[a.band] ?? 3) - (BAND_ORDER[b.band] ?? 3) ||
    b.score - a.score ||
    b.ts - a.ts
  );
}
