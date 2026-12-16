/* ============================================================
 * Calendar invitation emails carry their event time in the SUBJECT, in
 * Google's fixed phrasing. An invite whose meeting is already over cannot
 * be answered any more — yes/no/another time all stopped mattering when
 * the slot passed — so the "an invite is an open question" veto no longer
 * applies and the email can be cleared like the notice it has become.
 *
 *   "Invitation: Nora / Alex sync @ Tue Sep 15, 2026 10:00 - 10:30 (GMT+2) (Alex)"
 *   "Updated invitation: Alex / Dane weekly @ Wed Sep 9, 2026 14:15 - 14:45 (GMT+2) (…)"
 *   "Updated invitation: Office Hours @ Weekly from 13:00 to 14:00 on Thursday
 *      from Thu Jul 9 to Thu Sep 3 (GMT-4) (…)"         ← series: no year
 * ============================================================ */

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
};

/** "GMT-3" / "GMT+05:30" → offset in minutes east of UTC. `null` when the
 * zone is missing or not in that form ("(Eastern Time - New York)"): guessing
 * UTC would make a New York invite look over hours before it starts. */
function tzOffsetMinutes(s: string | undefined): number | null {
  if (!s) return null;
  const m = /gmt\s*([+-])\s*(\d{1,2})(?::(\d{2}))?/i.exec(s);
  if (!m) return null;
  const sign = m[1] === "-" ? -1 : 1;
  return sign * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}

function utcMs(y: number, mo: number, d: number, hh: number, mm: number, offsetMin: number): number {
  return Date.UTC(y, mo, d, hh, mm) - offsetMin * 60_000;
}

/**
 * The END of the event (or of the series) named in a calendar email subject,
 * epoch ms — or null when the subject does not carry Google's time phrasing
 * (Outlook invites, free-form titles). `emailTs` supplies the year a series
 * omits. Returns null rather than guessing: a null keeps the invite veto on.
 */
export function inviteEventEndMs(subject: string, emailTs: number): number | null {
  const s = subject.replace(/\s+/g, " ");
  // single event: "@ Tue Sep 15, 2026 10:00 - 10:30 (GMT+2)"
  const one =
    /@\s*(?:[A-Za-z]{3},?\s+)?([A-Za-z]{3,4})\s+(\d{1,2}),\s*(\d{4})\s+(\d{1,2}):(\d{2})\s*(?:[-–]\s*(\d{1,2}):(\d{2}))?\s*(\(GMT[^)]*\))?/i.exec(
      s,
    );
  if (one) {
    const mo = MONTHS[one[1].toLowerCase()];
    if (mo === undefined) return null;
    const y = Number(one[3]);
    const d = Number(one[2]);
    const endH = Number(one[6] ?? one[4]);
    const endM = Number(one[7] ?? one[5]);
    const off = tzOffsetMinutes(one[8]);
    if (off === null) return null;
    let end = utcMs(y, mo, d, endH, endM, off);
    // an end before the start wraps past midnight
    if (one[6] && end < utcMs(y, mo, d, Number(one[4]), Number(one[5]), off)) end += 86_400_000;
    return end;
  }
  // all-day single event: "@ Tue Sep 15, 2026 (GMT+2)" — ends at the next midnight
  const allDay = /@\s*(?:[A-Za-z]{3},?\s+)?([A-Za-z]{3,4})\s+(\d{1,2}),\s*(\d{4})\s*(\(GMT[^)]*\))?/i.exec(s);
  if (allDay) {
    const mo = MONTHS[allDay[1].toLowerCase()];
    if (mo === undefined) return null;
    const off = tzOffsetMinutes(allDay[4]);
    if (off === null) return null;
    return utcMs(Number(allDay[3]), mo, Number(allDay[2]) + 1, 0, 0, off);
  }
  // series: "… from HH:MM to HH:MM on Thursday from Thu Jul 9 to Thu Sep 3 (GMT-4)"
  const series =
    /from\s+(\d{1,2}):(\d{2})\s+to\s+(\d{1,2}):(\d{2}).*?\bto\s+(?:[A-Za-z]{3},?\s+)?([A-Za-z]{3,4})\s+(\d{1,2})(?:,\s*(\d{4}))?\s*(\(GMT[^)]*\))?/i.exec(
      s,
    );
  if (series) {
    const mo = MONTHS[series[5].toLowerCase()];
    if (mo === undefined) return null;
    const off = tzOffsetMinutes(series[8]);
    if (off === null) return null;
    const emailYear = new Date(emailTs).getUTCFullYear();
    let y = series[7] ? Number(series[7]) : emailYear;
    let end = utcMs(y, mo, Number(series[6]), Number(series[3]), Number(series[4]), off);
    // a series named without a year that "ends" before it was mailed spans
    // the new year
    if (!series[7] && end < emailTs) {
      y += 1;
      end = utcMs(y, mo, Number(series[6]), Number(series[3]), Number(series[4]), off);
    }
    return end;
  }
  return null;
}

/** Is the meeting (or series) this invitation email is about already over? */
export function inviteEnded(subject: string, emailTs: number, now: number): boolean {
  const end = inviteEventEndMs(subject, emailTs);
  return end !== null && end < now;
}
