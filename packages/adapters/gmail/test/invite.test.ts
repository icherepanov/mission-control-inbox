import { describe, expect, it } from "vitest";
import { describeRrule, extractThreadIcs, inviteAnchorMs, parseIcs, unfoldIcs } from "../src/invite";
import type { GmailClient } from "../src/client";

/* An invented invite in the shape Google Calendar sends: a VTIMEZONE block
 * ahead of the VEVENT (its DTSTART lines are a trap), TZID wall-clock times,
 * folded ATTENDEE lines, and PARTSTAT/ROLE on the guests. */
const GOOGLE_INVITE = [
  "BEGIN:VCALENDAR",
  "PRODID:-//Google Inc//Google Calendar 70.9054//EN",
  "VERSION:2.0",
  "CALSCALE:GREGORIAN",
  "METHOD:REQUEST",
  "BEGIN:VTIMEZONE",
  "TZID:America/New_York",
  "BEGIN:DAYLIGHT",
  "TZOFFSETFROM:-0500",
  "TZOFFSETTO:-0400",
  "TZNAME:EDT",
  "DTSTART:19700308T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
  "END:DAYLIGHT",
  "BEGIN:STANDARD",
  "TZOFFSETFROM:-0400",
  "TZOFFSETTO:-0500",
  "TZNAME:EST",
  "DTSTART:19701101T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
  "END:STANDARD",
  "END:VTIMEZONE",
  "BEGIN:VEVENT",
  "DTSTART;TZID=America/New_York:20260731T140000",
  "DTEND;TZID=America/New_York:20260731T150000",
  "RRULE:FREQ=WEEKLY;BYDAY=FR",
  "DTSTAMP:20260730T090000Z",
  "ORGANIZER;CN=Theo Park:mailto:theo@acme.example",
  "UID:0example0calendar0event0id@google.com",
  "ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE",
  " ;CN=Alex Montgomery;X-NUM-GUESTS=0:mailto:alex@acme.example",
  "ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=OPT-PARTICIPANT;PARTSTAT=ACCEPTED;RSVP=TRUE;CN=Da",
  " ne Foley;X-NUM-GUESTS=0:mailto:dane@acme.example",
  "DESCRIPTION:Agenda: choose the next release\\nThen open questions",
  "LOCATION:",
  "SEQUENCE:1",
  "STATUS:CONFIRMED",
  "SUMMARY:Roadmap review",
  "TRANSP:OPAQUE",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

describe("parseIcs", () => {
  it("reads a Google invitation", () => {
    const inv = parseIcs(GOOGLE_INVITE)!;
    expect(inv.uid).toBe("0example0calendar0event0id@google.com");
    expect(inv.method).toBe("REQUEST");
    expect(inv.summary).toBe("Roadmap review");
    // 14:00 in New York, not 14:00 UTC and not the VTIMEZONE's 1970 DTSTART
    expect(new Date(inv.startMs).toISOString()).toBe("2026-07-31T18:00:00.000Z");
    expect(new Date(inv.endMs).toISOString()).toBe("2026-07-31T19:00:00.000Z");
    expect(inv.tzid).toBe("America/New_York");
    expect(inv.allDay).toBe(false);
    expect(inv.organizer).toEqual({ email: "theo@acme.example", name: "Theo Park" });
    expect(inv.sequence).toBe(1);
    expect(inv.status).toBe("CONFIRMED");
    expect(inv.description).toBe("Agenda: choose the next release\nThen open questions");
  });

  it("keeps folded attendee lines, roles and answers", () => {
    const inv = parseIcs(GOOGLE_INVITE)!;
    expect(inv.attendees).toEqual([
      { email: "alex@acme.example", name: "Alex Montgomery", status: "NEEDS-ACTION" },
      { email: "dane@acme.example", name: "Dane Foley", optional: true, status: "ACCEPTED" },
    ]);
  });

  it("describes the recurrence for the card", () => {
    expect(describeRrule(parseIcs(GOOGLE_INVITE)!.rrule)).toBe("weekly on Friday");
    expect(describeRrule("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE")).toBe(
      "every 2 weeks on Monday, Wednesday",
    );
    expect(describeRrule(undefined)).toBeUndefined();
  });

  it("handles UTC stamps, all-day invites and DURATION", () => {
    const utc = parseIcs(
      [
        "BEGIN:VCALENDAR",
        "METHOD:REQUEST",
        "BEGIN:VEVENT",
        "UID:u1",
        "DTSTART:20260731T180000Z",
        "DURATION:PT45M",
        "SUMMARY:Webinar dry run",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    )!;
    expect(new Date(utc.startMs).toISOString()).toBe("2026-07-31T18:00:00.000Z");
    expect(utc.endMs - utc.startMs).toBe(45 * 60_000);

    const allDay = parseIcs(
      [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT",
        "UID:u2",
        "DTSTART;VALUE=DATE:20260731",
        "DTEND;VALUE=DATE:20260801",
        "SUMMARY:Team offsite",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    )!;
    expect(allDay.allDay).toBe(true);
    // UTC midnight by construction — the card's all-day label and the route's
    // day window both read this back in UTC, so the contract is pinned here
    expect(allDay.startMs).toBe(Date.UTC(2026, 6, 31));
    expect(new Date(allDay.startMs).toISOString()).toBe("2026-07-31T00:00:00.000Z");
  });

  it("reports an RSVP echo as METHOD:REPLY so the card can ignore it", () => {
    const reply = parseIcs(
      [
        "BEGIN:VCALENDAR",
        "METHOD:REPLY",
        "BEGIN:VEVENT",
        "UID:u3",
        "DTSTART:20260731T180000Z",
        "DTEND:20260731T190000Z",
        "SUMMARY:Roadmap review",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    )!;
    expect(reply.method).toBe("REPLY");
  });

  it("judges the upcoming occurrence of a series, not a past master DTSTART", () => {
    const series = parseIcs(GOOGLE_INVITE)!; // weekly, DTSTART Fri 31 Jul 2026
    const duringTheSeries = Date.parse("2026-09-15T12:00:00Z"); // six weeks later
    // a past master start with an RRULE: anchor on now so the calendar lookup
    // lands on the instance still ahead
    expect(inviteAnchorMs(series, duringTheSeries)).toBe(duringTheSeries);
    // a start still in the future is judged as sent
    expect(inviteAnchorMs(series, Date.parse("2026-07-30T12:00:00Z"))).toBe(series.startMs);
    // no recurrence: a one-off in the past stays in the past (it reads
    // "already happened", which is the truth)
    expect(inviteAnchorMs({ startMs: series.startMs }, duringTheSeries)).toBe(series.startMs);
  });

  it("returns null for a document with no event", () => {
    expect(parseIcs("BEGIN:VCALENDAR\r\nEND:VCALENDAR")).toBeNull();
    expect(parseIcs("not an ics at all")).toBeNull();
  });

  it("unfolds continuation lines", () => {
    expect(unfoldIcs("SUMMARY:Long\r\n  tail")).toEqual(["SUMMARY:Long tail"]);
  });
});

describe("extractThreadIcs", () => {
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");

  function client(over: Partial<GmailClient["users"]> = {}): GmailClient {
    return {
      users: {
        async getProfile() {
          return { data: {} };
        },
        threads: {
          async list() {
            return { data: {} };
          },
          async get() {
            return {
              data: {
                messages: [
                  {
                    id: "m-old",
                    internalDate: "1000",
                    payload: {
                      mimeType: "multipart/mixed",
                      parts: [
                        { mimeType: "text/html", body: { data: b64("<p>old</p>") } },
                        {
                          mimeType: "text/calendar",
                          filename: "invite.ics",
                          body: { data: b64(GOOGLE_INVITE.replace("SEQUENCE:1", "SEQUENCE:0")) },
                        },
                      ],
                    },
                  },
                  {
                    id: "m-new",
                    internalDate: "2000",
                    payload: {
                      mimeType: "multipart/mixed",
                      parts: [
                        {
                          mimeType: "multipart/alternative",
                          parts: [{ mimeType: "text/plain", body: { data: b64("updated") } }],
                        },
                        {
                          mimeType: "application/ics",
                          filename: "invite.ics",
                          body: { attachmentId: "att-1" },
                        },
                      ],
                    },
                  },
                ],
              },
            };
          },
        },
        history: {
          async list() {
            return { data: {} };
          },
        },
        messages: {
          async send() {
            return { data: {} };
          },
          attachments: {
            // NOT an arrow function, and it asserts on `this`: the real
            // googleapis method reads this.context, so a detached call
            // (`const get = …attachments.get`) fails there, while an
            // arrow-function fake would happily pass.
            async get(this: unknown, params: { messageId: string; id: string }) {
              if (!this || (this as { marker?: string }).marker !== "attachments") {
                throw new TypeError("Cannot read properties of undefined (reading 'context')");
              }
              if (params.id !== "att-1") throw new Error(`unexpected attachment ${params.id}`);
              return { data: { data: b64(GOOGLE_INVITE) } };
            },
            marker: "attachments",
          },
        },
        ...over,
      },
    } as GmailClient;
  }

  it("takes the newest calendar part in the thread and follows attachment ids", async () => {
    const found = await extractThreadIcs(client(), "t1");
    expect(found?.messageId).toBe("m-new");
    expect(parseIcs(found!.ics)!.sequence).toBe(1); // the reschedule, not the original
  });

  it("returns null when nothing in the thread carries an event", async () => {
    const plain = client({
      threads: {
        async list() {
          return { data: {} };
        },
        async get() {
          return {
            data: {
              messages: [
                {
                  id: "m1",
                  internalDate: "1",
                  payload: { mimeType: "text/plain", body: { data: b64("just mail") } },
                },
              ],
            },
          };
        },
      },
    });
    expect(await extractThreadIcs(plain, "t2")).toBeNull();
  });
});
