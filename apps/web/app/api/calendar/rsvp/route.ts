import { audit } from "@mission-control/db";
import { z } from "zod";
import { invalidBody, readJson } from "@/lib/http";
import { requireConnectedSource, userAdapterContext } from "@/lib/services";
import { withSession } from "@/lib/session";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const BodySchema = z.object({
  /** the event on the owner's own calendar (from /api/calendar/invite) */
  eventId: z.string().min(1),
  response: z.enum(["accepted", "declined", "tentative"]),
  /** the card this was answered from — audit trail only */
  itemId: z.string().optional(),
  /** optional note sent to the organizer with the answer */
  comment: z.string().max(500).optional(),
});

/**
 * Answer a meeting invitation: sets the person's responseStatus on their own
 * calendar and lets Google notify the organizer — the same effect as pressing
 * Yes / Maybe / No in Gmail. Reached only from a button they pressed.
 */
export async function POST(req: Request) {
  return withSession(async (userId) => {
    const parsed = BodySchema.safeParse(await readJson(req));
    if (!parsed.success) return invalidBody(parsed.error, "calendar/rsvp");
    const { eventId, response, itemId, comment } = parsed.data;

    const { db, creds } = await requireConnectedSource(userId, "gmail", "Google is not connected");
    const { rsvpEvent } = await import("@mission-control/adapter-gmail");
    const result = await rsvpEvent(await userAdapterContext(db, userId, creds), {
      eventId,
      response,
      ...(comment ? { comment } : {}),
    });
    if (!result.ok) {
      return Response.json(
        {
          error: result.needsReconnect
            ? "Google needs one more permission to answer invites — open Connections and reconnect Google."
            : (result.error ?? "Could not send the answer"),
          ...(result.needsReconnect ? { needsReconnect: true } : {}),
        },
        { status: result.needsReconnect ? 403 : 422 },
      );
    }
    await audit(db, userId, "calendar.rsvp", {
      eventId,
      response,
      ...(itemId ? { itemId } : {}),
      ...(comment ? { withComment: true } : {}),
    }).catch(() => {});
    return Response.json({ ok: true, status: result.status });
  });
}
