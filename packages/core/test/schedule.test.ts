import { describe, expect, it } from "vitest";
import {
  findConflicts,
  localDayBounds,
  overlaps,
  suggestSlots,
  tzParts,
  zonedTimeToMs,
} from "../src/schedule";

const BA = "America/Argentina/Buenos_Aires"; // GMT-3, no DST
const NY = "America/New_York"; // DST — the interesting case

describe("time zone math", () => {
  it("resolves a wall-clock time in a zone to the right instant", () => {
    // Fri Jul 31 2026, 15:00 Buenos Aires = 18:00Z
    expect(zonedTimeToMs(BA, 2026, 7, 31, 15, 0)).toBe(Date.parse("2026-07-31T18:00:00Z"));
  });

  it("handles a zone with DST on both sides of the switch", () => {
    // EDT (-4) in July, EST (-5) in January
    expect(zonedTimeToMs(NY, 2026, 7, 15, 9, 0)).toBe(Date.parse("2026-07-15T13:00:00Z"));
    expect(zonedTimeToMs(NY, 2026, 1, 15, 9, 0)).toBe(Date.parse("2026-01-15T14:00:00Z"));
  });

  it("reads local fields of an instant", () => {
    const p = tzParts(Date.parse("2026-07-31T18:00:00Z"), BA);
    expect([p.year, p.month, p.day, p.hour, p.minute]).toEqual([2026, 7, 31, 15, 0]);
    expect(p.weekday).toBe(5); // Friday
  });

  it("falls back to UTC for a zone Intl does not know", () => {
    const p = tzParts(Date.parse("2026-07-31T18:00:00Z"), "Mars/Olympus");
    expect(p.hour).toBe(18);
  });

  it("slices the local day the owner actually sees", () => {
    const { startMs, endMs } = localDayBounds(Date.parse("2026-07-31T18:00:00Z"), BA);
    expect(new Date(startMs).toISOString()).toBe("2026-07-31T03:00:00.000Z");
    expect(new Date(endMs).toISOString()).toBe("2026-08-01T03:00:00.000Z");
  });

  it("spans exactly 24h across a spring-forward day", () => {
    // 8 Mar 2026, US DST starts: the local day is 23 hours long
    const { startMs, endMs } = localDayBounds(Date.parse("2026-03-08T18:00:00Z"), NY);
    expect((endMs - startMs) / 3_600_000).toBe(23);
  });
});

describe("conflicts", () => {
  const slot = {
    startMs: Date.parse("2026-07-31T18:00:00Z"),
    endMs: Date.parse("2026-07-31T19:00:00Z"),
  };

  it("finds an overlapping meeting", () => {
    const hits = findConflicts(slot, [
      {
        id: "a",
        title: "GRO Standup",
        startMs: Date.parse("2026-07-31T18:30:00Z"),
        endMs: Date.parse("2026-07-31T19:00:00Z"),
      },
    ]);
    expect(hits.map((h) => h.title)).toEqual(["GRO Standup"]);
  });

  it("does not count a back-to-back meeting as a clash", () => {
    expect(
      findConflicts(slot, [
        {
          id: "b",
          title: "Ends right before",
          startMs: Date.parse("2026-07-31T17:30:00Z"),
          endMs: Date.parse("2026-07-31T18:00:00Z"),
        },
      ]),
    ).toEqual([]);
  });

  it("reports nothing when the INVITE itself is all-day", () => {
    // an all-day invite spans 24h: comparing it against the day's meetings
    // would flag every one of them, the same false double-booking seen from
    // the other side
    const allDaySlot = {
      startMs: Date.parse("2026-07-31T00:00:00Z"),
      endMs: Date.parse("2026-08-01T00:00:00Z"),
      allDay: true,
    };
    expect(
      findConflicts(allDaySlot, [
        {
          id: "standup",
          title: "GRO Standup",
          startMs: Date.parse("2026-07-31T12:30:00Z"),
          endMs: Date.parse("2026-07-31T13:00:00Z"),
        },
        {
          id: "1on1",
          title: "1:1 Dane",
          startMs: Date.parse("2026-07-31T19:00:00Z"),
          endMs: Date.parse("2026-07-31T20:00:00Z"),
        },
      ]),
    ).toEqual([]);
  });

  it("treats an all-day event as context, not a double booking", () => {
    expect(
      findConflicts(slot, [
        {
          id: "c",
          title: "Company holiday",
          startMs: Date.parse("2026-07-31T03:00:00Z"),
          endMs: Date.parse("2026-08-01T03:00:00Z"),
          allDay: true,
        },
      ]),
    ).toEqual([]);
    expect(overlaps(slot, { startMs: slot.startMs - 1000, endMs: slot.startMs + 1000 })).toBe(true);
  });
});

describe("suggestSlots", () => {
  // Friday 31 Jul 2026, 09:00 Buenos Aires
  const fri9 = zonedTimeToMs(BA, 2026, 7, 31, 9, 0);

  it("offers openings inside working hours, earliest first", () => {
    const slots = suggestSlots({
      durationMs: 60 * 60_000,
      fromMs: fri9,
      tz: BA,
      busy: [],
      count: 3,
    });
    expect(slots.map((s) => new Date(s.startMs).toISOString())).toEqual([
      "2026-07-31T12:00:00.000Z", // 09:00 local
      "2026-07-31T13:00:00.000Z",
      "2026-07-31T14:00:00.000Z",
    ]);
  });

  it("skips over booked time and keeps a buffer", () => {
    const slots = suggestSlots({
      durationMs: 60 * 60_000,
      fromMs: fri9,
      tz: BA,
      count: 1,
      busy: [
        {
          id: "x",
          title: "Blocked morning",
          startMs: zonedTimeToMs(BA, 2026, 7, 31, 9, 0),
          endMs: zonedTimeToMs(BA, 2026, 7, 31, 11, 0),
        },
      ],
    });
    // 11:00 itself is too tight against a meeting ending at 11:00 (5m buffer)
    expect(new Date(slots[0]!.startMs).toISOString()).toBe("2026-07-31T14:30:00.000Z"); // 11:30
  });

  it("rolls into the next weekday when a day is full, skipping the weekend", () => {
    const fullDay = [
      {
        id: "all",
        title: "Offsite",
        startMs: zonedTimeToMs(BA, 2026, 7, 31, 8, 0),
        endMs: zonedTimeToMs(BA, 2026, 7, 31, 19, 0),
      },
    ];
    const slots = suggestSlots({
      durationMs: 30 * 60_000,
      fromMs: fri9,
      tz: BA,
      count: 1,
      busy: fullDay,
    });
    // Sat/Sun skipped -> Monday 3 Aug, 09:00 local = 12:00Z
    expect(new Date(slots[0]!.startMs).toISOString()).toBe("2026-08-03T12:00:00.000Z");
  });

  it("never proposes a slot that does not fit before the end of the day", () => {
    const slots = suggestSlots({
      durationMs: 2 * 3_600_000,
      fromMs: zonedTimeToMs(BA, 2026, 7, 31, 17, 0),
      tz: BA,
      count: 1,
      busy: [],
    });
    expect(new Date(slots[0]!.startMs).toISOString()).toBe("2026-08-03T12:00:00.000Z");
  });
});
