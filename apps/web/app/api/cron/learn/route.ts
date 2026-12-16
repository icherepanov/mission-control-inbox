import { getInstanceConfig } from "@mission-control/config";
import { getDb, listOnboardedUsers, listStyleExamples, saveStyleProfile } from "@mission-control/db";
import { buildEnricher } from "@/lib/ai";
import { authorizeCron, cronResponse, withDeadline } from "@/lib/cron";
import { resolveUserConfig } from "@/lib/services";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Per-user ceiling, below maxDuration so the summary log always gets written
 * even if one person's learning pass hangs on the model. */
const PER_USER_MS = 120_000;

/** Vercel Cron entrypoint (vercel.json: daily). Per user, it refreshes the
 * writing-style profile replies are drafted in, from their approved drafts. */
export async function GET(req: Request) {
  const denied = authorizeCron(req);
  if (denied) return denied;

  const db = getDb();
  const owner = getInstanceConfig().owner.email.toLowerCase();
  const users = [...new Set([owner, ...(await listOnboardedUsers(db))])];

  const perUser: Record<string, unknown> = {};
  await Promise.all(
    users.map(async (userId) => {
      try {
        perUser[userId] = await withDeadline(
          PER_USER_MS,
          `learn ${userId}`,
          async () => {
            const cfg = await resolveUserConfig(db, userId);
            const { setup } = await buildEnricher(db, userId, cfg);
            if (!setup.available) return { skipped: "AI unavailable" };
            const { createAiSdkGateway, distillStyleProfile, MIN_STYLE_EXAMPLES } = await import(
              "@mission-control/enrichment"
            );
            const examples = await listStyleExamples(db, userId);
            if (examples.length < MIN_STYLE_EXAMPLES) {
              return { skipped: `${examples.length} approved drafts, ${MIN_STYLE_EXAMPLES} needed` };
            }
            const gateway = createAiSdkGateway({ keys: setup.keys, routes: setup.routes });
            const profile = await distillStyleProfile(cfg, gateway, examples);
            if (profile) await saveStyleProfile(db, userId, profile);
            return { styleProfile: Boolean(profile) };
          },
        );
      } catch (e) {
        perUser[userId] = { error: e instanceof Error ? e.message : String(e) };
      }
    }),
  );

  console.log("[cron/learn]", JSON.stringify(perUser));
  return cronResponse(perUser);
}
