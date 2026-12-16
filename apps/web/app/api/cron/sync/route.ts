import { getInstanceConfig } from "@mission-control/config";
import { getDb, getSettingsByPrefix, listOnboardedUsers, setSetting } from "@mission-control/db";
import { authorizeCron, cronResponse, mapLimit, withDeadline } from "@/lib/cron";
import { runSyncPass } from "@/lib/services";
import { syncPlanFor, type OpenedStamp } from "@/lib/inactive";
import { OPENED_PREFIX, openedKey, syncLastKey } from "@/lib/settings-keys";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Per-user ceiling. Below maxDuration so the summary log always gets written
 * even when one person's source API hangs. */
const PER_USER_MS = 90_000;
/** Users synced at once. Each pass holds several DB connections (pool max 10)
 * and several external calls; this keeps them from starving each other. */
const USER_CONCURRENCY = 4;
/** Stop STARTING users after this, leaving room for the last ones to finish
 * inside maxDuration (300s) with PER_USER_MS to spare. The rest go first next
 * tick, because the order is least-recently-synced first. */
const START_BUDGET_MS = 180_000;
/** Vercel Cron entrypoint (vercel.json: every 5 min). Fans out over
 * every onboarded user who opened the app in the last two weeks (plus the
 * instance owner, always) and runs the same
 * sweep-then-enrich pipeline the manual Sync button uses, with each
 * person's own credentials + config. CRON_SECRET-authenticated. */
export async function GET(req: Request) {
  const denied = authorizeCron(req);
  if (denied) return denied;

  const db = getDb();
  const owner = getInstanceConfig().owner.email.toLowerCase();
  const everyone = [...new Set([owner, ...(await listOnboardedUsers(db))])];

  // two weeks without opening the app: not swept (lib/inactive). Someone the
  // cron has never seen open it gets a stamp now, so the clock starts today.
  const opened = await getSettingsByPrefix<OpenedStamp>(db, OPENED_PREFIX).catch(() => null);
  const paused: string[] = [];
  const users: string[] = [];
  for (const u of everyone) {
    // the stamps could not be read: sweep everyone
    const plan = opened ? syncPlanFor(u, owner, opened.get(openedKey(u))) : "sync";
    if (plan === "paused") {
      paused.push(u);
      continue;
    }
    if (plan === "baseline") await setSetting(db, openedKey(u), { ts: Date.now(), baseline: true }).catch(() => {});
    users.push(u);
  }

  // least recently synced first, in ONE read: whoever a budget-limited tick
  // left out is at the front of the next one, so nobody starves
  const last = await getSettingsByPrefix<{ ts?: number }>(db, "sync.last:").catch(
    () => new Map<string, { ts?: number }>(),
  );
  const lastTs = (u: string) => last.get(syncLastKey(u))?.ts ?? 0;
  users.sort((a, b) => lastTs(a) - lastTs(b));

  const perUser: Record<string, unknown> = {};
  const { skipped } = await mapLimit(
    users,
    USER_CONCURRENCY,
    async (userId) => {
      // per-lane leases live inside runSyncPass now, so a browser tick on one
      // source cannot make this tick skip the user's other sources
      try {
        perUser[userId] = await withDeadline(PER_USER_MS, `sync ${userId}`, async () => {
          const { sweeps, enrich, autoRead, autoReadLinear, judge, groom, lessons } = await runSyncPass(db, userId);
          // the judge block is the only trace of whether the decision model ran,
          // was skipped (and why), or has nothing to say; without it a saved
          // key and an off switch look the same in the log
          return {
            sweeps,
            enrich,
            autoRead,
            ...(autoReadLinear ? { autoReadLinear } : {}),
            ...(judge ? { judge } : {}),
            ...(groom ? { groom } : {}),
            ...(lessons ? { lessons } : {}),
          };
        });
      } catch (e) {
        // A deadline does not cancel the work that overran it; the lane lease it
        // still holds is what stops the next tick from starting a second run of
        // that lane, and it expires on its own.
        perUser[userId] = { error: e instanceof Error ? e.message : String(e) };
      }
    },
    { startBudgetMs: START_BUDGET_MS },
  );

  console.log(
    "[cron/sync]",
    JSON.stringify({ users: users.length, ...(paused.length ? { paused } : {}), ...(skipped.length ? { deferred: skipped } : {}), perUser }),
  );
  return cronResponse(perUser);
}
