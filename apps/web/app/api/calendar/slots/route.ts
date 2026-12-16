import { suggestSlots } from "@mission-control/core";
import { z } from "zod";
import { invalidBody, readJson, serverError } from "@/lib/http";
import { requireConnectedSource, userAdapterContext } from "@/lib/services";
import { withSession } from "@/lib/session";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const BodySchema = z.object({
  durationMs: z.number().int().positive().max(12 * 3_600_000),
  /** start looking here (the invite's own day, or now) */
  fromMs: z.number().int().positive(),
  tz: z.string().min(1).max(64),
  count: z.number().int().min(1).max(6).optional(),
  daysAhead: z.number().int().min(1).max(21).optional(),
});

/**
 * Free slots that would actually work — read off the owner's calendar, inside
 * working hours, weekdays, clear of everything booked. Feeds the "propose
 * another time" reply so the alternatives offered are real openings instead
 * of a guess.
 */
export async function POST(req: Request) {
  return withSession(async (userId) => {
    const parsed = BodySchema.safeParse(await readJson(req));
    if (!parsed.success) return invalidBody(parsed.error, "calendar/slots");
    const { durationMs, fromMs, tz, count = 3, daysAhead = 10 } = parsed.data;

    const { db, creds } = await requireConnectedSource(userId, "gmail", "Google is not connected");
    // never propose a time that has already passed, however stale the card is
    const from = Math.max(fromMs, Date.now());
    const { classifyGoogleFailure, fetchScheduleWindow } = await import(
      "@mission-control/adapter-gmail"
    );
    try {
      const busy = await fetchScheduleWindow(await userAdapterContext(db, userId, creds), {
        fromMs: from,
        toMs: from + (daysAhead + 1) * 24 * 3_600_000,
        maxResults: 250,
      });
      const slots = suggestSlots({
        durationMs,
        fromMs: from,
        tz,
        count,
        daysAhead,
        busy: busy.map((e) => ({
          id: e.id,
          title: e.title,
          startMs: e.startMs,
          endMs: e.endMs,
          allDay: e.allDay,
        })),
      });
      return Response.json({ slots });
    } catch (e) {
      const failure = classifyGoogleFailure(e);
      if (failure.needsReconnect || failure.apiDisabled) {
        return Response.json({
          slots: [],
          ...(failure.apiDisabled ? { apiDisabled: true } : { needsReconnect: true }),
        });
      }
      return serverError(e, "calendar/slots");
    }
  });
}
