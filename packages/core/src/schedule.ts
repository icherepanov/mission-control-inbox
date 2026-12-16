/* ============================================================
 * Schedule arithmetic for judging a meeting invite: does the
 * proposed slot clash with something, and when is the owner
 * actually free? Pure functions — no Google, no network.
 *
 * Time zones come from Intl (the platform's own tz database), so
 * "Friday 15:00 in New York" resolves correctly across DST with
 * nothing new to install.
 * ============================================================ */

export interface TimeSlot {
  startMs: number;
  endMs: number;
}

/** A block of the owner's day the invite has to fit around. */
export interface BusyBlock extends TimeSlot {
  id: string;
  title: string;
  /** all-day events are context ("company holiday"), never a clash */
  allDay?: boolean;
}

export interface TzParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number; // 0-23
  minute: number;
  second: number;
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
}

const FORMATTERS = new Map<string, Intl.DateTimeFormat>();
const WEEKDAYS: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function formatter(tz: string): Intl.DateTimeFormat {
  let f = FORMATTERS.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    });
    FORMATTERS.set(tz, f);
  }
  return f;
}

/** Wall-clock fields of an instant as seen in `tz`. Falls back to UTC when
 * the caller passes a tz Intl doesn't know (a stale browser value must not
 * take the whole panel down). */
export function tzParts(ms: number, tz: string): TzParts {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = formatter(tz).formatToParts(new Date(ms));
  } catch {
    parts = formatter("UTC").formatToParts(new Date(ms));
  }
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "0";
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    hour: Number(get("hour")),
    minute: Number(get("minute")),
    second: Number(get("second")),
    weekday: WEEKDAYS[get("weekday")] ?? 0,
  };
}

/** Offset of `tz` at that instant, in ms (positive east of UTC). */
export function tzOffsetMs(ms: number, tz: string): number {
  const p = tzParts(ms, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
}

/** The instant a wall-clock time in `tz` refers to. Two passes: the first
 * offset is looked up at the naive-UTC guess, the second at the candidate
 * instant, which is what makes DST-boundary days come out right. */
export function zonedTimeToMs(
  tz: string,
  y: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
): number {
  const guess = Date.UTC(y, month - 1, day, hour, minute, 0);
  const first = guess - tzOffsetMs(guess, tz);
  return guess - tzOffsetMs(first, tz);
}

/** Local midnight-to-midnight around `ms`, as instants. */
export function localDayBounds(ms: number, tz: string): { startMs: number; endMs: number } {
  const p = tzParts(ms, tz);
  const startMs = zonedTimeToMs(tz, p.year, p.month, p.day, 0, 0);
  // + 26h then back to that day's midnight: DST-proof "next midnight"
  const nextDay = tzParts(startMs + 26 * 3_600_000, tz);
  const endMs = zonedTimeToMs(tz, nextDay.year, nextDay.month, nextDay.day, 0, 0);
  return { startMs, endMs };
}

/** Half-open overlap: back-to-back meetings do NOT overlap. */
export function overlaps(a: TimeSlot, b: TimeSlot): boolean {
  return a.startMs < b.endMs && b.startMs < a.endMs;
}

/** Everything already on the calendar that collides with the slot. All-day
 * events are excluded on purpose: a birthday or a company holiday is context,
 * not a reason to call 15:00 double-booked. The exclusion is SYMMETRIC — an
 * all-day invite spans 24h, so comparing it against the day's meetings would
 * report every one of them as a clash, which is the same false double-booking
 * seen from the other side. */
export function findConflicts(
  slot: TimeSlot & { allDay?: boolean },
  busy: BusyBlock[],
): BusyBlock[] {
  if (slot.allDay) return [];
  return busy
    .filter((b) => !b.allDay && overlaps(slot, b))
    .sort((x, y) => x.startMs - y.startMs);
}

export interface SuggestOpts {
  durationMs: number;
  busy: BusyBlock[];
  /** nothing before this instant is offered (now, or the invite's own start) */
  fromMs: number;
  tz: string;
  count?: number;
  /** local working window, inclusive start / exclusive end */
  workStartHour?: number;
  workEndHour?: number;
  /** breathing room kept on both sides of an existing meeting */
  bufferMs?: number;
  daysAhead?: number;
  /** candidate starts sit on this grid (from the top of the working hour) */
  stepMs?: number;
  /** Sat/Sun are skipped unless this is true */
  includeWeekends?: boolean;
}

/**
 * Free slots that actually fit the meeting: inside working hours, on the
 * grid, clear of everything already booked (plus a buffer), weekdays only.
 * Earliest first — "when could this move to" answered with real openings
 * rather than a guess.
 */
export function suggestSlots(o: SuggestOpts): TimeSlot[] {
  const {
    durationMs,
    busy,
    fromMs,
    tz,
    count = 3,
    workStartHour = 9,
    workEndHour = 18,
    bufferMs = 5 * 60_000,
    daysAhead = 10,
    stepMs = 30 * 60_000,
    includeWeekends = false,
  } = o;
  if (durationMs <= 0 || count <= 0) return [];
  const timed = busy.filter((b) => !b.allDay);
  const out: TimeSlot[] = [];
  const cursor = fromMs;

  for (let d = 0; d <= daysAhead && out.length < count; d++) {
    const dayAnchor = cursor + d * 24 * 3_600_000;
    const p = tzParts(dayAnchor, tz);
    if (!includeWeekends && (p.weekday === 0 || p.weekday === 6)) continue;
    const dayStart = zonedTimeToMs(tz, p.year, p.month, p.day, workStartHour, 0);
    const dayEnd = zonedTimeToMs(tz, p.year, p.month, p.day, workEndHour, 0);
    let t = Math.max(dayStart, fromMs);
    // snap forward onto the grid measured from the start of the working day
    if (t > dayStart) {
      const steps = Math.ceil((t - dayStart) / stepMs);
      t = dayStart + steps * stepMs;
    }
    while (t + durationMs <= dayEnd && out.length < count) {
      const slot = { startMs: t, endMs: t + durationMs };
      const padded = { startMs: t - bufferMs, endMs: t + durationMs + bufferMs };
      const clash = timed.find((b) => overlaps(padded, b));
      if (!clash) {
        out.push(slot);
        t += durationMs;
      } else {
        // jump straight past the blocking meeting instead of crawling
        const steps = Math.ceil((clash.endMs + bufferMs - t) / stepMs);
        t += Math.max(1, steps) * stepMs;
      }
    }
  }
  return out;
}
