import { classifySyncError, TRANSIENT_FAILURES_BEFORE_ERROR } from "@mission-control/core";
import type { SourceHealthEntry } from "@/lib/types";

/** What one lane's sweep reported, as far as health is concerned. */
export interface LaneOutcome {
  adapterId?: string;
  error?: string;
  warnings?: string[];
  /** the lane did not run this pass (lease held) — its entry is left alone */
  skipped?: string;
}

/**
 * Fold one sync pass into the stored per-source health.
 *
 * MERGED, not replaced: the browser's 60-second tick sweeps only Slack, and
 * writing just that pass's outcome would wipe the Linear failure the cron
 * recorded. Each lane's entry changes only when that lane actually ran —
 * error on failure, warning on a degraded success, gone on a clean one.
 *
 * A dead credential is red at once: nothing fixes it but the person. A 503,
 * a reset connection or a timeout fixes itself on the next tick, so the first
 * ones are an amber "retrying" and only a run of them becomes a failure: one
 * 503 must not say "the stored credential may be wrong" about a key that is fine.
 *
 * Pure (the clock is injected) so the whole policy is testable.
 */
export function mergeSourceHealth(
  health: Record<string, SourceHealthEntry>,
  sweeps: readonly LaneOutcome[],
  now: number = Date.now(),
): Record<string, SourceHealthEntry> {
  const out = { ...health };
  for (const s of sweeps) {
    if (!s.adapterId || s.skipped) continue;
    if (s.error) {
      const message = String(s.error).slice(0, 200);
      const kind = classifySyncError(message);
      const failures = (out[s.adapterId]?.failures ?? 0) + 1;
      out[s.adapterId] =
        kind === "credential" || failures >= TRANSIENT_FAILURES_BEFORE_ERROR
          ? { error: message, kind, failures, ts: now }
          : {
              warning: `${s.adapterId} did not answer (${message}). Not a key problem — retrying every sync.`,
              kind,
              failures,
              ts: now,
            };
    } else if (s.warnings?.length) {
      // worked, with a feature degraded (a missing Slack scope): shown, never red
      out[s.adapterId] = { warning: String(s.warnings[0]).slice(0, 300), ts: now };
    } else {
      delete out[s.adapterId];
    }
  }
  return out;
}
