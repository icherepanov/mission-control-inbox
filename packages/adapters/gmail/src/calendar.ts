/* ============================================================
 * Google Calendar — powers the "next meeting" widget and invite
 * answers. Rides on the SAME Google OAuth connection as Gmail; the
 * consent flow requests the calendar scopes alongside the gmail
 * ones, so one "Connect Google" covers both. A refresh token that
 * lacks them surfaces as needsReconnect upstream.
 * ============================================================ */

import { calendar } from "@googleapis/calendar";
import { googleAuth } from "./google-auth";
import type { calendar_v3 } from "@googleapis/calendar";
import type { AdapterContext } from "@mission-control/core";
import { AdapterAuthError, classifyGoogleFailure } from "./errors";

const REQUEST_TIMEOUT_MS = 15_000;

export interface CalendarClientLike {
  events: {
    list(params: {
      calendarId: string;
      timeMin?: string;
      timeMax?: string;
      singleEvents?: boolean;
      orderBy?: string;
      maxResults?: number;
      /** the iCalendar UID from an invite's .ics — how a mail maps to an event */
      iCalUID?: string;
    }): Promise<{ data: calendar_v3.Schema$Events }>;
    /** optional: RSVP needs the current event before patching it */
    get?(params: {
      calendarId: string;
      eventId: string;
    }): Promise<{ data: calendar_v3.Schema$Event }>;
    /** optional: answering an invite (calendar.events scope) */
    patch?(params: {
      calendarId: string;
      eventId: string;
      sendUpdates?: string;
      requestBody: calendar_v3.Schema$Event;
    }): Promise<{ data: calendar_v3.Schema$Event }>;
  };
}

export function createOAuthCalendarClient(ctx: AdapterContext): CalendarClientLike {
  const { clientId, clientSecret, refreshToken, accessToken } = ctx.credentials;
  if (!clientId || !clientSecret || (!refreshToken && !accessToken)) {
    throw new AdapterAuthError("google credentials missing for calendar");
  }
  const auth = googleAuth({ clientId, clientSecret, refreshToken, accessToken });
  return calendar({ version: "v3", auth, timeout: REQUEST_TIMEOUT_MS });
}

export interface UpcomingEvent {
  id: string;
  title: string;
  startMs: number;
  endMs: number;
  allDay: boolean;
  /** the one-click join link: Google Meet, or a video link from conference data */
  meetUrl?: string;
  /** the event in Google Calendar */
  eventUrl?: string;
}

const toMs = (d: calendar_v3.Schema$EventDateTime | undefined): number => {
  const v = d?.dateTime ?? d?.date;
  const ms = v ? Date.parse(v) : NaN;
  return Number.isFinite(ms) ? ms : 0;
};

function joinUrl(e: calendar_v3.Schema$Event): string | undefined {
  if (e.hangoutLink) return e.hangoutLink;
  const video = e.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video");
  if (video?.uri) return video.uri;
  // meetings scheduled with a bare link in `location` (Zoom, Meet pasted by hand)
  if (e.location && /^https?:\/\/\S+$/.test(e.location.trim())) return e.location.trim();
  return undefined;
}

/**
 * Upcoming events from the primary calendar, oldest first. Skips events the
 * owner DECLINED and cancelled ghosts — a meeting you said no to must not
 * count down in the corner of your screen.
 */
export async function fetchUpcomingEvents(
  clientOrCtx: CalendarClientLike | AdapterContext,
  opts: { timeMinMs: number; timeMaxMs: number; maxResults?: number } ,
): Promise<UpcomingEvent[]> {
  const client =
    "events" in clientOrCtx ? clientOrCtx : createOAuthCalendarClient(clientOrCtx as AdapterContext);
  const res = await client.events.list({
    calendarId: "primary",
    timeMin: new Date(opts.timeMinMs).toISOString(),
    timeMax: new Date(opts.timeMaxMs).toISOString(),
    singleEvents: true,
    orderBy: "startTime",
    maxResults: opts.maxResults ?? 10,
  });
  const out: UpcomingEvent[] = [];
  for (const e of res.data.items ?? []) {
    if (!e.id || e.status === "cancelled") continue;
    const self = e.attendees?.find((a) => a.self);
    if (self?.responseStatus === "declined") continue;
    const startMs = toMs(e.start);
    const endMs = toMs(e.end) || startMs;
    if (!startMs) continue;
    const allDay = !!e.start?.date && !e.start?.dateTime;
    out.push({
      id: e.id,
      title: (e.summary ?? "").trim() || "(untitled)",
      startMs,
      endMs,
      allDay,
      ...(joinUrl(e) ? { meetUrl: joinUrl(e) } : {}),
      ...(e.htmlLink ? { eventUrl: e.htmlLink } : {}),
    });
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

/* ============================================================
 * Invite triage: is the proposed slot any good, and answering it
 * ============================================================ */

export interface ScheduleEvent extends UpcomingEvent {
  /** ties an event back to the invitation mail it came from */
  iCalUID?: string;
  /** the owner's own answer: accepted | declined | tentative | needsAction */
  myResponse?: string;
  /** ROLE=OPT-PARTICIPANT — showing up is optional */
  optional?: boolean;
  organizer?: { name?: string; email?: string };
  guestCount?: number;
}

function mapScheduleEvent(e: calendar_v3.Schema$Event): ScheduleEvent | null {
  if (!e.id || e.status === "cancelled") return null;
  const startMs = toMs(e.start);
  if (!startMs) return null;
  const self = e.attendees?.find((a) => a.self);
  const join = joinUrl(e);
  return {
    id: e.id,
    title: (e.summary ?? "").trim() || "(untitled)",
    startMs,
    endMs: toMs(e.end) || startMs,
    allDay: !!e.start?.date && !e.start?.dateTime,
    ...(join ? { meetUrl: join } : {}),
    ...(e.htmlLink ? { eventUrl: e.htmlLink } : {}),
    ...(e.iCalUID ? { iCalUID: e.iCalUID } : {}),
    ...(self?.responseStatus ? { myResponse: self.responseStatus } : {}),
    ...(self?.optional ? { optional: true } : {}),
    ...(e.organizer
      ? {
          organizer: {
            ...(e.organizer.displayName ? { name: e.organizer.displayName } : {}),
            ...(e.organizer.email ? { email: e.organizer.email } : {}),
          },
        }
      : {}),
    ...(e.attendees?.length ? { guestCount: e.attendees.length } : {}),
  };
}

const client = (c: CalendarClientLike | AdapterContext): CalendarClientLike =>
  "events" in c ? c : createOAuthCalendarClient(c as AdapterContext);

/**
 * Everything on the primary calendar between two instants — the owner's day
 * around a proposed meeting. DECLINED events are dropped (a meeting you said
 * no to is not a conflict); all-day events come back flagged so the caller
 * can show them as context instead of a clash.
 */
export async function fetchScheduleWindow(
  clientOrCtx: CalendarClientLike | AdapterContext,
  opts: { fromMs: number; toMs: number; maxResults?: number },
): Promise<ScheduleEvent[]> {
  const res = await client(clientOrCtx).events.list({
    calendarId: "primary",
    timeMin: new Date(opts.fromMs).toISOString(),
    timeMax: new Date(opts.toMs).toISOString(),
    singleEvents: true,
    orderBy: "startTime",
    maxResults: opts.maxResults ?? 100,
  });
  const out: ScheduleEvent[] = [];
  for (const e of res.data.items ?? []) {
    const mapped = mapScheduleEvent(e);
    if (!mapped) continue;
    if (mapped.myResponse === "declined") continue;
    out.push(mapped);
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

/**
 * The calendar event an invitation mail refers to, matched by iCalendar UID.
 * A recurring series returns one entry per instance, so the instance nearest
 * the invite's own start wins — answering must land on the right occurrence.
 */
export async function findEventByIcalUid(
  clientOrCtx: CalendarClientLike | AdapterContext,
  uid: string,
  aroundMs: number,
  opts: { preferUpcoming?: boolean } = {},
): Promise<ScheduleEvent | null> {
  const res = await client(clientOrCtx).events.list({
    calendarId: "primary",
    iCalUID: uid,
    singleEvents: true,
    timeMin: new Date(aroundMs - 7 * 24 * 3_600_000).toISOString(),
    timeMax: new Date(aroundMs + 30 * 24 * 3_600_000).toISOString(),
    maxResults: 50,
  });
  const mapped = (res.data.items ?? [])
    .map(mapScheduleEvent)
    .filter((e): e is ScheduleEvent => !!e);
  if (!mapped.length) return null;
  // For a series judged from "now", the nearest instance is often the one that
  // just ended — the owner cares about the next one they can still attend.
  if (opts.preferUpcoming) {
    const upcoming = mapped
      .filter((e) => e.endMs > aroundMs)
      .sort((a, b) => a.startMs - b.startMs);
    if (upcoming.length) return upcoming[0]!;
  }
  return mapped.reduce((best, e) =>
    Math.abs(e.startMs - aroundMs) < Math.abs(best.startMs - aroundMs) ? e : best,
  );
}

export type RsvpResponse = "accepted" | "declined" | "tentative";

export interface RsvpResult {
  ok: boolean;
  status?: RsvpResponse;
  /** the grant lacks calendar.events — one re-consent fixes it */
  needsReconnect?: boolean;
  error?: string;
}

/**
 * Answer an invitation: set the owner's own responseStatus on the event and
 * let Google notify the organizer (sendUpdates: all) — exactly what pressing
 * Yes/No in Gmail does. Only the owner's own attendee row is touched.
 */
export async function rsvpEvent(
  clientOrCtx: CalendarClientLike | AdapterContext,
  opts: { eventId: string; response: RsvpResponse; comment?: string },
): Promise<RsvpResult> {
  const cal = client(clientOrCtx);
  if (!cal.events.get || !cal.events.patch) {
    return { ok: false, error: "calendar client cannot write" };
  }
  try {
    const current = (await cal.events.get({ calendarId: "primary", eventId: opts.eventId })).data;
    const attendees = current.attendees ?? [];
    if (!attendees.some((a) => a.self)) {
      return {
        ok: false,
        error: "You are not on the guest list for this event — answer it in Google Calendar.",
      };
    }
    await cal.events.patch({
      calendarId: "primary",
      eventId: opts.eventId,
      sendUpdates: "all",
      requestBody: {
        attendees: attendees.map((a) =>
          a.self
            ? {
                ...a,
                responseStatus: opts.response,
                ...(opts.comment ? { comment: opts.comment } : {}),
              }
            : a,
        ),
      },
    });
    return { ok: true, status: opts.response };
  } catch (e) {
    const failure = classifyGoogleFailure(e);
    return {
      ok: false,
      error: failure.message,
      ...(failure.needsReconnect ? { needsReconnect: true } : {}),
    };
  }
}
