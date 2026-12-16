import { z } from "zod";
import { sendEmailReply } from "@/lib/replies";
import { withSession } from "@/lib/session";
import { invalidBody, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const BodySchema = z.object({
  itemId: z.string(),
  body: z.string().min(1),
  /** reply all (the default, as in Gmail) or the sender only */
  replyAll: z.boolean().optional(),
});

/** Send an approved email reply into the card's thread. Requires the
 * gmail.send scope — when the stored grant predates it, we return
 * needsReconnect so the UI can point at Connections. Only reached
 * after the owner approves the drafted text. */
export async function POST(req: Request) {
  return withSession(async (userId) => {
    const parsed = BodySchema.safeParse(await readJson(req));
    if (!parsed.success) {
      return invalidBody(parsed.error, "gmail/send");
    }
    const r = await sendEmailReply(userId, parsed.data.itemId, parsed.data.body, { replyAll: parsed.data.replyAll });
    return Response.json({ ok: true, to: r.to, cc: r.cc });
  });
}
