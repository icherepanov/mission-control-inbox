import { applyDecision, getDb, getMutes } from "@mission-control/db";
import { after } from "next/server";
import { z } from "zod";
import { syncReadToSource } from "@/lib/source-sync";
import { withSession } from "@/lib/session";
import { invalidBody, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const BodySchema = z.object({
  itemId: z.string(),
  action: z.enum(["done", "wait", "irrelevant", "open", "undo", "external"]),
  meta: z.record(z.string(), z.unknown()).default({}),
});

/** Every decision is memory: logged to the decisions
 * table + the event spine, feeding the nightly learning pass. */
export async function POST(req: Request) {
  return withSession(async (userId) => {
    const body = BodySchema.safeParse(await readJson(req));
    if (!body.success) {
      return invalidBody(body.error, "decisions");
    }
    const db = getDb();
    await applyDecision(db, { userId, ...body.data });

    const action = body.data.action;
    if (action === "done" || action === "irrelevant" || action === "wait" || action === "undo") {
      // outbound sync is best-effort — run it after the response so a slow
      // source API never delays the keyboard flow
      after(async () => {
        try {
          await syncReadToSource(db, userId, body.data.itemId, action, body.data.meta);
        } catch (e) {
          console.warn("[decisions] outbound read-sync failed:", e instanceof Error ? e.message : e);
        }
      });
    }

    // return updated mute count so the client can toast accurately
    let muteCount: number | undefined;
    const mk = String(body.data.meta.muteKey ?? "");
    if (body.data.action === "irrelevant" && mk) {
      const mutes = await getMutes(db, userId);
      muteCount = mutes[mk] ?? 0;
    }
    return Response.json({ ok: true, muteCount });
  });
}
