import { findConflicts, localDayBounds, tzParts, zonedTimeToMs } from "@mission-control/core";
import { getDb } from "@mission-control/db";
import { z } from "zod";
import { invalidBody, readJson } from "@/lib/http";
import { loadCredentials, loadOwnedItem, resolveUserConfig, sourceStatus, userAdapterContext } from "@/lib/services";
import { withSession } from "@/lib/session";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

const BodySchema = z.object({
  itemId: z.string().min(1),
  /** the browser's IANA zone — the day the owner sees is the day we slice */
  tz: z.string().min(1).max(64).optional(),
});

/** The instants covering an all-day date as the VIEWER experiences it:
 * midnight-to-midnight in their zone on that calendar date. */
function allDayBounds(dateMs: number, tz?: string): { startMs: number; endMs: number } {
  if (!tz) return { startMs: dateMs, endMs: dateMs + 24 * 3_600_000 };
  const d = tzParts(dateMs, "UTC"); // the calendar date the .ics named
  const startMs = zonedTimeToMs(tz, d.year, d.month, d.day, 0, 0);
  return { ...localDayBounds(startMs, tz) };
}

/** iCalendar PARTSTAT -> the Calendar API's responseStatus vocabulary */
function partstatToResponse(partstat: string | undefined): string | null {
  switch ((partstat ?? "").toUpperCase()) {
    case "ACCEPTED":
      return "accepted";
    case "DECLINED":
      return "declined";
    case "TENTATIVE":
      return "tentative";
    case "NEEDS-ACTION":
      return "needsAction";
    default:
      return null;
  }
}

/**
 * Everything needed to judge a meeting invitation that arrived by email:
 * the exact slot from the invite's own .ics, the owner's answer so far, and
 * the surrounding day from Google Calendar — what runs before it, what runs
 * after, and what it collides with.
 *
 * Read-only. Answering happens in /api/calendar/rsvp.
 */
export async function POST(req: Request) {
  return withSession(async (userId) => {
    const parsed = BodySchema.safeParse(await readJson(req));
    if (!parsed.success) return invalidBody(parsed.error, "calendar/invite");
    const { itemId, tz } = parsed.data;

    const db = getDb();
    const creds = await loadCredentials(db, userId);
    if (!sourceStatus(creds).gmail) return Response.json({ invite: null, connected: false });

    await loadOwnedItem(db, userId, itemId, "gmail");
    const threadId = itemId.replace(/^gmail:/, "");

    const {
      classifyGoogleFailure,
      createOAuthGmailClient,
      extractThreadIcs,
      parseIcs,
      describeRrule,
      fetchScheduleWindow,
      findEventByIcalUid,
      inviteAnchorMs,
    } = await import("@mission-control/adapter-gmail");
    const ctx = await userAdapterContext(db, userId, creds);

    let found;
    try {
      found = await extractThreadIcs(createOAuthGmailClient(ctx), threadId);
    } catch (e) {
      const failure = classifyGoogleFailure(e);
      if (failure.needsReconnect) return Response.json({ invite: null, needsReconnect: true });
      console.error("[calendar/invite] ics", e instanceof Error ? e.stack : e);
      return Response.json({ invite: null });
    }
    // no calendar payload, or the mail is somebody else's RSVP echo /
    // a cancellation — nothing here for the owner to answer
    if (!found) return Response.json({ invite: null });
    const ics = parseIcs(found.ics);
    if (!ics || ics.method === "REPLY") return Response.json({ invite: null });

    // a series .ics can describe the master occurrence, long past; the card
    // should judge the occurrence still ahead of the owner
    const anchorMs = inviteAnchorMs(ics, Date.now());
    const invite = {
      uid: ics.uid,
      summary: ics.summary,
      startMs: ics.startMs,
      endMs: ics.endMs,
      allDay: ics.allDay,
      ...(ics.location ? { location: ics.location } : {}),
      ...(ics.tzid ? { tzid: ics.tzid } : {}),
      ...(describeRrule(ics.rrule) ? { repeats: describeRrule(ics.rrule) } : {}),
      ...(ics.organizer ? { organizer: ics.organizer } : {}),
      attendees: ics.attendees,
      ...(ics.method ? { method: ics.method } : {}),
      ...(ics.status ? { status: ics.status } : {}),
      cancelled: ics.method === "CANCEL" || ics.status === "CANCELLED",
    };
    const me = (ics.attendees ?? []).find((a) => a.email === userId.toLowerCase());

    // ---- the calendar half: my answer + the day around the slot ----
    type ScheduleEvent = Awaited<ReturnType<typeof fetchScheduleWindow>>[number];
    let event: ScheduleEvent | null = null;
    let day: ScheduleEvent[] = [];
    let conflicts: unknown[] = [];
    let needsReconnect = false;
    let apiDisabled = false;
    let enableUrl: string | undefined;
    try {
      event = await findEventByIcalUid(ctx, ics.uid, anchorMs, {
        // a series whose .ics start is already past: take the occurrence still
        // ahead, not whichever one sits closest to now
        preferUpcoming: anchorMs !== ics.startMs,
      });
      // the resolved occurrence wins over a stale master DTSTART
      if (event && anchorMs !== ics.startMs) {
        invite.startMs = event.startMs;
        invite.endMs = event.endMs;
      }
      // An all-day DTSTART is a calendar DATE parsed as UTC midnight, not an
      // instant in anyone's zone. Read the DATE in UTC, then slice THAT date's
      // local day: passing the instant to localDayBounds lands on the day
      // before for every viewer west of UTC, and a fixed 00:00Z–24:00Z window
      // clips the edges of everyone else's day.
      const bounds = ics.allDay
        ? allDayBounds(invite.startMs, tz)
        : tz
          ? localDayBounds(invite.startMs, tz)
          : { startMs: invite.startMs - 10 * 3_600_000, endMs: invite.startMs + 10 * 3_600_000 };
      const events = await fetchScheduleWindow(ctx, {
        fromMs: bounds.startMs,
        toMs: bounds.endMs,
        maxResults: 60,
      });
      // the invite's own event is on the calendar already (Google adds it the
      // moment the mail lands) — it must not be listed as its own neighbour
      // or counted as a clash with itself
      const others = events.filter((e) => e.iCalUID !== ics.uid && e.id !== event?.id);
      day = others;
      conflicts = findConflicts(
        { startMs: invite.startMs, endMs: invite.endMs, allDay: ics.allDay },
        others.map((e) => ({
          id: e.id,
          title: e.title,
          startMs: e.startMs,
          endMs: e.endMs,
          allDay: e.allDay,
        })),
      );
    } catch (e) {
      const failure = classifyGoogleFailure(e);
      if (failure.apiDisabled) {
        apiDisabled = true;
        enableUrl = failure.enableUrl;
      } else if (failure.needsReconnect) needsReconnect = true;
      else console.error("[calendar/invite] calendar", e instanceof Error ? e.stack : e);
    }

    // whoever is looking at the card signs the reply: a teammate's proposal
    // must not go out under the instance owner's name
    const cfg = await resolveUserConfig(db, userId).catch(() => null);
    return Response.json({
      invite,
      event,
      day,
      conflicts,
      ...(cfg?.owner.firstName ? { signature: cfg.owner.firstName } : {}),
      // the calendar is authoritative; the .ics PARTSTAT covers the case where
      // the event has not landed on the calendar yet
      myResponse: event?.myResponse ?? partstatToResponse(me?.status) ?? null,
      optional: event?.optional ?? me?.optional ?? false,
      needsReconnect,
      apiDisabled,
      ...(enableUrl ? { enableUrl } : {}),
      now: Date.now(),
    });
  });
}
