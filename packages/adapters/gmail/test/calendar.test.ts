import { describe, expect, it } from "vitest";
import type { calendar_v3 } from "@googleapis/calendar";
import {
  fetchScheduleWindow,
  fetchUpcomingEvents,
  findEventByIcalUid,
  rsvpEvent,
  type CalendarClientLike,
} from "../src/calendar";

const NOW = Date.parse("2026-07-30T14:00:00Z");

const items = [
  {
    id: "e-standup",
    summary: "GRO Standup",
    status: "confirmed",
    start: { dateTime: "2026-07-30T14:30:00Z" },
    end: { dateTime: "2026-07-30T15:00:00Z" },
    hangoutLink: "https://meet.google.com/abc-defg-hij",
    htmlLink: "https://calendar.google.com/event?eid=standup",
  },
  {
    id: "e-declined",
    summary: "Skipped it",
    status: "confirmed",
    start: { dateTime: "2026-07-30T15:00:00Z" },
    end: { dateTime: "2026-07-30T15:30:00Z" },
    attendees: [{ self: true, responseStatus: "declined" }],
  },
  {
    id: "e-cancelled",
    summary: "Ghost",
    status: "cancelled",
    start: { dateTime: "2026-07-30T16:00:00Z" },
    end: { dateTime: "2026-07-30T16:30:00Z" },
  },
  {
    id: "e-allday",
    summary: "Company holiday",
    status: "confirmed",
    start: { date: "2026-07-30" },
    end: { date: "2026-07-31" },
  },
  {
    id: "e-zoom",
    summary: "Webinar dry run",
    status: "confirmed",
    start: { dateTime: "2026-07-30T17:00:00Z" },
    end: { dateTime: "2026-07-30T17:45:00Z" },
    location: "https://zoom.us/j/123456",
  },
];

const client: CalendarClientLike = {
  events: {
    async list() {
      return { data: { items } };
    },
  },
};

describe("fetchUpcomingEvents", () => {
  it("maps events, skips declined and cancelled, keeps join links", async () => {
    const events = await fetchUpcomingEvents(client, {
      timeMinMs: NOW,
      timeMaxMs: NOW + 24 * 3_600_000,
    });
    expect(events.map((e) => e.id)).toEqual(["e-allday", "e-standup", "e-zoom"]);

    const standup = events.find((e) => e.id === "e-standup")!;
    expect(standup).toMatchObject({
      title: "GRO Standup",
      allDay: false,
      meetUrl: "https://meet.google.com/abc-defg-hij",
      eventUrl: "https://calendar.google.com/event?eid=standup",
    });
    expect(standup.startMs).toBe(Date.parse("2026-07-30T14:30:00Z"));

    // a bare video URL in `location` counts as the join link (Zoom et al.)
    expect(events.find((e) => e.id === "e-zoom")!.meetUrl).toBe("https://zoom.us/j/123456");
    // all-day events carry the flag so the widget can leave them out of countdowns
    expect(events.find((e) => e.id === "e-allday")!.allDay).toBe(true);
  });
});

/* ================= invite triage ================= */

const INVITE_UID = "0example0calendar0event0id@google.com";
const INVITE_START = Date.parse("2026-07-31T18:00:00Z");

/** the invite's own event plus the rest of that day */
const dayItems: calendar_v3.Schema$Event[] = [
  {
    id: "e-roadmap_20260731T140000Z",
    iCalUID: INVITE_UID,
    summary: "Roadmap review",
    status: "confirmed",
    start: { dateTime: "2026-07-31T18:00:00Z" },
    end: { dateTime: "2026-07-31T19:00:00Z" },
    organizer: { email: "theo@acme.example", displayName: "Theo Park" },
    attendees: [
      { email: "theo@acme.example", organizer: true, responseStatus: "accepted" },
      { email: "alex@acme.example", self: true, responseStatus: "needsAction", optional: true },
    ],
    htmlLink: "https://calendar.google.com/event?eid=roadmap",
  },
  {
    id: "e-standup",
    summary: "GRO Standup",
    status: "confirmed",
    start: { dateTime: "2026-07-31T18:30:00Z" },
    end: { dateTime: "2026-07-31T19:00:00Z" },
    attendees: [{ email: "alex@acme.example", self: true, responseStatus: "accepted" }],
  },
  {
    id: "e-skipped",
    summary: "Meeting I declined",
    status: "confirmed",
    start: { dateTime: "2026-07-31T20:00:00Z" },
    end: { dateTime: "2026-07-31T20:30:00Z" },
    attendees: [{ email: "alex@acme.example", self: true, responseStatus: "declined" }],
  },
];

describe("fetchScheduleWindow", () => {
  it("returns the day with my own answer, minus what I declined", async () => {
    const events = await fetchScheduleWindow(
      { events: { async list() { return { data: { items: dayItems } } } } },
      { fromMs: INVITE_START - 3_600_000, toMs: INVITE_START + 3_600_000 },
    );
    expect(events.map((e) => e.id)).toEqual(["e-roadmap_20260731T140000Z", "e-standup"]);
    expect(events[0]).toMatchObject({
      iCalUID: INVITE_UID,
      myResponse: "needsAction",
      optional: true,
      guestCount: 2,
      organizer: { email: "theo@acme.example", name: "Theo Park" },
    });
  });
});

describe("findEventByIcalUid", () => {
  it("picks the recurring instance nearest the invited slot", async () => {
    const instances = [
      { ...dayItems[0], id: "inst-jul24", start: { dateTime: "2026-07-24T18:00:00Z" }, end: { dateTime: "2026-07-24T19:00:00Z" } },
      dayItems[0],
      { ...dayItems[0], id: "inst-aug07", start: { dateTime: "2026-08-07T18:00:00Z" }, end: { dateTime: "2026-08-07T19:00:00Z" } },
    ];
    let asked: { iCalUID?: string } = {};
    const event = await findEventByIcalUid(
      {
        events: {
          async list(params) {
            asked = params;
            return { data: { items: instances } };
          },
        },
      },
      INVITE_UID,
      INVITE_START,
    );
    expect(asked.iCalUID).toBe(INVITE_UID);
    expect(event?.id).toBe("e-roadmap_20260731T140000Z");
  });

  it("prefers the NEXT occurrence when asked, not the nearest one", async () => {
    const now = Date.parse("2026-09-15T12:00:00Z");
    const instances = [
      { ...dayItems[0], id: "just-ended", start: { dateTime: "2026-09-15T11:00:00Z" }, end: { dateTime: "2026-09-15T11:30:00Z" } },
      { ...dayItems[0], id: "next-up", start: { dateTime: "2026-09-18T18:00:00Z" }, end: { dateTime: "2026-09-18T19:00:00Z" } },
    ];
    const client: CalendarClientLike = {
      events: { async list() { return { data: { items: instances } } } },
    };
    // nearest to now is the one that ended 30 minutes ago…
    expect((await findEventByIcalUid(client, INVITE_UID, now))?.id).toBe("just-ended");
    // …but a series is judged on the occurrence still ahead
    expect(
      (await findEventByIcalUid(client, INVITE_UID, now, { preferUpcoming: true }))?.id,
    ).toBe("next-up");
  });

  it("returns null when the invite never landed on the calendar", async () => {
    const event = await findEventByIcalUid(
      { events: { async list() { return { data: { items: [] } } } } },
      INVITE_UID,
      INVITE_START,
    );
    expect(event).toBeNull();
  });
});

describe("rsvpEvent", () => {
  function writable(event: calendar_v3.Schema$Event) {
    const patches: calendar_v3.Schema$Event[] = [];
    const sends: (string | undefined)[] = [];
    const client: CalendarClientLike = {
      events: {
        async list() {
          return { data: { items: [] } };
        },
        async get() {
          return { data: event };
        },
        async patch(params) {
          patches.push(params.requestBody);
          sends.push(params.sendUpdates);
          return { data: event };
        },
      },
    };
    return { client, patches, sends };
  }

  it("sets only my own answer and notifies the organizer", async () => {
    const { client, patches, sends } = writable(dayItems[0]!);
    const res = await rsvpEvent(client, {
      eventId: "e-roadmap_20260731T140000Z",
      response: "accepted",
    });
    expect(res).toEqual({ ok: true, status: "accepted" });
    expect(sends[0]).toBe("all");
    expect(patches[0]!.attendees).toEqual([
      // the organizer's row is passed through untouched
      { email: "theo@acme.example", organizer: true, responseStatus: "accepted" },
      { email: "alex@acme.example", self: true, responseStatus: "accepted", optional: true },
    ]);
  });

  it("carries a note to the organizer when one is given", async () => {
    const { client, patches } = writable(dayItems[0]!);
    await rsvpEvent(client, {
      eventId: "e-roadmap",
      response: "tentative",
      comment: "Can we start 30 minutes later?",
    });
    const me = patches[0]!.attendees!.find((a) => a.self)!;
    expect(me).toMatchObject({
      responseStatus: "tentative",
      comment: "Can we start 30 minutes later?",
    });
  });

  it("refuses an event I am not a guest of instead of patching it", async () => {
    const { client, patches } = writable({
      id: "e-someone-else",
      attendees: [{ email: "theo@acme.example", responseStatus: "accepted" }],
    });
    const res = await rsvpEvent(client, { eventId: "e-someone-else", response: "accepted" });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not on the guest list/i);
    expect(patches).toHaveLength(0);
  });

  it("reports a missing-scope failure as needsReconnect", async () => {
    const client: CalendarClientLike = {
      events: {
        async list() {
          return { data: { items: [] } };
        },
        async get() {
          throw Object.assign(new Error("Request had insufficient authentication scopes"), {
            code: 403,
          });
        },
        async patch() {
          return { data: {} };
        },
      },
    };
    const res = await rsvpEvent(client, { eventId: "e", response: "declined" });
    expect(res).toMatchObject({ ok: false, needsReconnect: true });
  });

  it("cannot write through a read-only client", async () => {
    const res = await rsvpEvent(
      { events: { async list() { return { data: { items: [] } } } } },
      { eventId: "e", response: "accepted" },
    );
    expect(res).toMatchObject({ ok: false });
  });
});
