/* ============================================================
 * Who the cron syncs. A teammate who has not opened the app for two weeks
 * is not swept: every pass costs their Gmail, Slack and Linear API calls
 * and an AI brief per new card, for a list nobody reads. Opening the app
 * (any feed read) wakes them: the page syncs on load, and the cron picks
 * them up again from its next tick. The owner is always synced. Pure, so
 * it is tested (test/inactive.test.ts).
 * ============================================================ */

/** how long without opening the app before the cron stops sweeping */
export const PAUSE_AFTER_MS = 14 * 86_400_000;
/** a feed read restamps the open at most this often (one write an hour) */
export const OPEN_STAMP_EVERY_MS = 60 * 60_000;

export interface OpenedStamp {
  ts?: number;
  /** written by the cron for someone it had never seen open the app: the
   * pause clock starts at that tick, not at zero */
  baseline?: boolean;
}

export type SyncPlan = "sync" | "baseline" | "paused";

/** What the cron does with this person this tick. */
export function syncPlanFor(userId: string, owner: string, opened: OpenedStamp | undefined, now = Date.now()): SyncPlan {
  if (userId === owner) return "sync";
  if (typeof opened?.ts !== "number") return "baseline";
  return now - opened.ts > PAUSE_AFTER_MS ? "paused" : "sync";
}

/** Should this feed read write a fresh open stamp? */
export function shouldStampOpen(opened: OpenedStamp | undefined, now = Date.now()): boolean {
  return typeof opened?.ts !== "number" || !!opened.baseline || now - opened.ts > OPEN_STAMP_EVERY_MS;
}
