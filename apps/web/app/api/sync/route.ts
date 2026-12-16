import { getDb } from "@mission-control/db";
import { runSyncPass } from "@/lib/services";
import { withSession } from "@/lib/session";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Manual "sync now" — the header Sync button. Scheduled sweeps run in
 * /api/cron/sync every 5 minutes; this is the user-triggered catch-up. The
 * pass itself lives in runSyncPass, shared with the cron.
 *
 * `?sources=slack` sweeps only the named sources — the client uses this for a
 * light ~60s Slack tick while the app is open, so direct messages surface in
 * near-real-time without waiting on the 5-minute cron. */
export async function POST(req: Request) {
  return withSession(async (userId) => {
    const db = getDb();
    const only = new URL(req.url).searchParams
      .get("sources")
      ?.split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    // Concurrency is guarded inside runSyncPass, per lane: a Slack-only tick from
    // this route and a full cron pass can run at once without either sweeping the
    // same source twice, which one whole-user lease could only achieve by making
    // the cron skip the user entirely.
    return Response.json(await runSyncPass(db, userId, only ? { only } : {}));
  });
}
