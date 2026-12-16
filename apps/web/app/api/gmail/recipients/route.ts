import { emailRecipients } from "@/lib/replies";
import { withSession } from "@/lib/session";

export const dynamic = "force-dynamic";
export const maxDuration = 20;

/** Who a reply on this card would reach: the person answered and everyone
 * else on that message. Read-only; the screen shows it before Send, and the
 * owner picks reply all (default) or the sender only. */
export async function GET(req: Request) {
  return withSession(async (userId) =>
    Response.json(await emailRecipients(userId, new URL(req.url).searchParams.get("itemId") ?? "")),
  );
}
