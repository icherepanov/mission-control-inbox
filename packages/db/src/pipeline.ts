export { sweepSource } from "./sweep";
export type { SweepResult } from "./sweep";
export type { InboxWhere } from "./inbox-drain";
export { enrichPending } from "./enrich-pass";
export type { EnrichResult } from "./enrich-pass";
export { judgePending } from "./judge-pass";
export type { JudgeResult, JudgeRunner } from "./judge-pass";

/* ============================================================
 * Sync + enrichment pipeline. Called from the Vercel cron
 * (/api/cron/sync, per user) and the manual Sync button. All
 * background work flows through here — request handlers stay thin.
 * ============================================================ */
