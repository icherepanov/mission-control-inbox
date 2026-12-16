import type { CanonicalItem } from "@mission-control/core";
import type { SweepDeps } from "./client";
import { groupSlackMessages } from "./grouping";
import { DM_SEEN_MAX } from "./limits";
import { listDmsFallback, readDmHistories, searchDms, throwIfNothingSucceeded } from "./sweep/dms";
import { linkMessages, resolvePeopleMentions } from "./sweep/enrich";
import { fetchMentionContext, searchAddressed, searchMentions } from "./sweep/mentions";
import { reconcileReadCursors } from "./sweep/reconcile";
import { newSweepState } from "./sweep/state";
import { readOwnThreads } from "./sweep/threads";

/* ============================================================
 * Sweep: fetch + normalize + group
 * Each lane is one step in sweep/; this runs them in order on one shared
 * state (sweep/state.ts). The order is load-bearing: a later step reads what
 * an earlier one left in the state.
 * ============================================================ */

export async function sweep(
  deps: SweepDeps,
  sinceMs: number,
  prev: { dmSeen?: Record<string, number>; teamHost?: string } = {},
): Promise<{
  items: CanonicalItem[];
  readMarks: { channel: string; lastReadTs: number }[];
  dmSeen: Record<string, number>;
  teamHost?: string;
  /** see PollResult.warnings */
  warnings: string[];
}> {
  const s = newSweepState(deps, sinceMs, prev);

  await searchMentions(s); // (a)
  await searchAddressed(s); // (a1)
  await fetchMentionContext(s); // (a2)
  await readOwnThreads(s); // (a3)
  await searchDms(s); // (b)
  await listDmsFallback(s);
  const nextDmSeen = await readDmHistories(s);
  throwIfNothingSucceeded(s);

  await resolvePeopleMentions(s); // (c)
  const teamHost = await linkMessages(s, prev); // (d)

  const { ctx, ownerSlackId, pool } = s;
  const items = groupSlackMessages(pool, { ownerSlackId, userId: ctx.userId });

  const { readMarks, warnings } = await reconcileReadCursors(s);

  const trimmedSeen = Object.fromEntries(
    Object.entries(nextDmSeen)
      .sort((a, b) => b[1] - a[1])
      .slice(0, DM_SEEN_MAX),
  );
  return {
    items,
    readMarks,
    dmSeen: trimmedSeen,
    warnings,
    ...(teamHost ? { teamHost } : {}),
  };
}
