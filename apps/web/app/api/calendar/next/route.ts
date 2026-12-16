import { getDb } from "@mission-control/db";
import { loadCredentials, sourceStatus, userAdapterContext } from "@/lib/services";
import { serverError } from "@/lib/http";
import { withSession } from "@/lib/session";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Upcoming meetings for the header widget: everything from 15 minutes ago
 * (an in-progress call still needs its Join button) to 36 hours ahead.
 * Read-only. `needsReconnect` = the Google connection predates the
 * calendar.readonly scope — one "Reconnect Google" fixes it. */
export async function GET() {
  return withSession(async (userId) => {
    const db = getDb();
    const creds = await loadCredentials(db, userId);
    if (!sourceStatus(creds).gmail) {
      return Response.json({ connected: false, events: [] });
    }
    const ctx = await userAdapterContext(db, userId, creds);
    const { classifyGoogleFailure, fetchUpcomingEvents } = await import(
      "@mission-control/adapter-gmail"
    );
    try {
      const now = Date.now();
      const events = await fetchUpcomingEvents(ctx, {
        timeMinMs: now - 15 * 60_000,
        timeMaxMs: now + 36 * 3_600_000,
        maxResults: 10,
      });
      return Response.json({ connected: true, events, now });
    } catch (e) {
      const failure = classifyGoogleFailure(e);
      // The Calendar API switched off in the Google Cloud project and a grant
      // missing the calendar scope BOTH answer 403. Saying "reconnect Google"
      // for the first one sends you round a loop that cannot fix it.
      if (failure.apiDisabled || failure.needsReconnect) {
        console.warn("[calendar]", failure.apiDisabled ? "API disabled" : "needs reconnect");
        return Response.json({
          connected: true,
          events: [],
          ...(failure.apiDisabled
            ? { apiDisabled: true, ...(failure.enableUrl ? { enableUrl: failure.enableUrl } : {}) }
            : { needsReconnect: true }),
        });
      }
      return serverError(e, "calendar/next");
    }
  });
}
