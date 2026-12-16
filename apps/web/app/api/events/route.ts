import { getDb, recordUsageEvents } from "@mission-control/db";
import { z } from "zod";
import { withSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const BodySchema = z.object({
  events: z
    .array(
      z.object({
        event: z.string().min(1).max(60),
        props: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .max(100),
});

/** First-party usage analytics sink. The client batches UI/decision
 * events here; props are sanitized server-side to dimensions only. */
export async function POST(req: Request) {
  return withSession(async (userId) => {
    const parsed = BodySchema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) return Response.json({ ok: false }, { status: 400 });
    const n = await recordUsageEvents(getDb(), userId, parsed.data.events);
    return Response.json({ ok: true, recorded: n });
  });
}
