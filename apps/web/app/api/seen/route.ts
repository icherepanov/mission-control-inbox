import { z } from "zod";
import { getDb, markSeen } from "@mission-control/db";
import { withSession } from "@/lib/session";
import { invalidBody, readJson } from "@/lib/http";
import { seenKey } from "@/lib/settings-keys";

export const dynamic = "force-dynamic";

const BodySchema = z.object({ itemId: z.string().min(1).max(300), ts: z.number().int().nonnegative() });

/** marks for cards older than this drop out of the map */
const KEEP_MS = 60 * 86_400_000;

/** A card was looked at: remember the version that was seen (its `ts`), so
 * the row stops saying "new" on every device until something happens on it
 * again. Only the caller's own map is written; an id that is not their card
 * changes nothing they can see, so this hot path has no ownership read. */
export async function POST(req: Request) {
  return withSession(async (userId) => {
    const parsed = BodySchema.safeParse(await readJson(req));
    if (!parsed.success) return invalidBody(parsed.error, "seen");
    await markSeen(getDb(), seenKey(userId), parsed.data.itemId, parsed.data.ts, Date.now() - KEEP_MS);
    return Response.json({ ok: true });
  });
}
