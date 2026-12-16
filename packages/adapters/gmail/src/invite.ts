/* ============================================================
 * Meeting invites that arrive by email.
 *
 * Every Google/Outlook invite carries the machine-readable truth
 * in a text/calendar part (invite.ics) — organizer, exact slot,
 * guest list, recurrence, and the UID that ties the mail back to
 * the event on the owner's calendar. Parsing that beats scraping
 * the localized HTML: "Fri Jul 31, 15:00" in the subject line is
 * written in the ORGANIZER's locale and time zone.
 *
 * Pure parser + one thin fetch. Contract-tested on fixtures.
 * ============================================================ */

import type { gmail_v1 } from "@googleapis/gmail";
import { zonedTimeToMs } from "@mission-control/core";
import type { GmailClient } from "./client";

export interface InviteAttendee {
  email: string;
  name?: string;
  /** ROLE=OPT-PARTICIPANT — "your attendance is optional" */
  optional?: boolean;
  /** NEEDS-ACTION | ACCEPTED | DECLINED | TENTATIVE */
  status?: string;
}

export interface ParsedInvite {
  /** iCalendar UID — the key for finding the event on the calendar */
  uid: string;
  /** REQUEST (an invite) | REPLY (someone's RSVP echo) | CANCEL | COUNTER */
  method?: string;
  sequence?: number;
  summary: string;
  description?: string;
  location?: string;
  startMs: number;
  endMs: number;
  allDay: boolean;
  tzid?: string;
  /** raw RRULE, present on a series ("FREQ=WEEKLY;BYDAY=FR") */
  rrule?: string;
  organizer?: { email: string; name?: string };
  attendees: InviteAttendee[];
  /** CONFIRMED | CANCELLED */
  status?: string;
}

/** RFC 5545 line folding: a continuation line starts with space or tab. */
export function unfoldIcs(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n")) {
    if (/^[ \t]/.test(raw) && out.length) out[out.length - 1] += raw.slice(1);
    else out.push(raw);
  }
  return out;
}

function unescapeText(v: string): string {
  return v
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\");
}

interface IcsLine {
  name: string;
  params: Record<string, string>;
  value: string;
}

function parseLine(line: string): IcsLine | null {
  const colon = line.indexOf(":");
  if (colon < 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const [name, ...paramParts] = head.split(";");
  const params: Record<string, string> = {};
  for (const p of paramParts) {
    const eq = p.indexOf("=");
    if (eq < 0) continue;
    params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name: (name ?? "").toUpperCase(), params, value };
}

/** DTSTART/DTEND in all three shapes Google and Outlook emit:
 * ...:20260731T180000Z (UTC), ;TZID=America/New_York:20260731T140000
 * (wall clock in a zone), ;VALUE=DATE:20260731 (all-day). */
export function parseIcsDate(
  line: IcsLine,
): { ms: number; allDay: boolean; tzid?: string } | null {
  const v = line.value.trim();
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (dateOnly) {
    const [, y, m, d] = dateOnly;
    return { ms: Date.UTC(Number(y), Number(m) - 1, Number(d)), allDay: true };
  }
  const dt = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  if (!dt) return null;
  const [, y, m, d, hh, mm, ss, z] = dt;
  const n = (s: string | undefined) => Number(s ?? 0);
  if (z === "Z") {
    return { ms: Date.UTC(n(y), n(m) - 1, n(d), n(hh), n(mm), n(ss)), allDay: false };
  }
  const tzid = line.params.TZID;
  if (tzid) {
    return { ms: zonedTimeToMs(tzid, n(y), n(m), n(d), n(hh), n(mm)), allDay: false, tzid };
  }
  // floating time (no zone, no Z): read it as UTC rather than guess
  return { ms: Date.UTC(n(y), n(m) - 1, n(d), n(hh), n(mm), n(ss)), allDay: false };
}

function mailto(value: string): string {
  return value.replace(/^mailto:/i, "").trim().toLowerCase();
}

/**
 * First VEVENT of an iCalendar document. VTIMEZONE blocks are skipped —
 * they carry their own DTSTART lines, and reading those as the meeting time
 * puts invites in 1970.
 */
export function parseIcs(text: string): ParsedInvite | null {
  const lines = unfoldIcs(text);
  let method: string | undefined;
  let inEvent = false;
  let depthOther = 0; // inside VTIMEZONE / VALARM / DAYLIGHT / STANDARD
  const ev: Partial<ParsedInvite> & { attendees: InviteAttendee[] } = { attendees: [] };
  let start: { ms: number; allDay: boolean; tzid?: string } | null = null;
  let end: { ms: number; allDay: boolean; tzid?: string } | null = null;
  let durationMs: number | null = null;

  for (const raw of lines) {
    const line = parseLine(raw);
    if (!line) continue;
    const { name, value } = line;

    if (name === "BEGIN") {
      const block = value.trim().toUpperCase();
      if (block === "VEVENT" && !ev.uid && !inEvent) inEvent = true;
      else if (inEvent) depthOther++;
      continue;
    }
    if (name === "END") {
      const block = value.trim().toUpperCase();
      if (block === "VEVENT" && inEvent && !depthOther) break; // first VEVENT wins
      if (inEvent && depthOther) depthOther--;
      continue;
    }
    if (!inEvent) {
      if (name === "METHOD") method = value.trim().toUpperCase();
      continue;
    }
    if (depthOther) continue;

    switch (name) {
      case "UID":
        ev.uid = value.trim();
        break;
      case "SUMMARY":
        ev.summary = unescapeText(value).trim();
        break;
      case "DESCRIPTION":
        ev.description = unescapeText(value).trim();
        break;
      case "LOCATION":
        ev.location = unescapeText(value).trim();
        break;
      case "STATUS":
        ev.status = value.trim().toUpperCase();
        break;
      case "SEQUENCE":
        ev.sequence = Number(value.trim()) || 0;
        break;
      case "RRULE":
        ev.rrule = value.trim();
        break;
      case "DTSTART":
        start = parseIcsDate(line);
        break;
      case "DTEND":
        end = parseIcsDate(line);
        break;
      case "DURATION": {
        // PT1H30M / PT45M / P1D — enough for what calendars actually send
        const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/i.exec(value.trim());
        if (m) {
          const [, d, h, mi] = m;
          durationMs =
            (Number(d ?? 0) * 24 * 60 + Number(h ?? 0) * 60 + Number(mi ?? 0)) * 60_000;
        }
        break;
      }
      case "ORGANIZER":
        ev.organizer = {
          email: mailto(value),
          ...(line.params.CN ? { name: line.params.CN } : {}),
        };
        break;
      case "ATTENDEE": {
        const email = mailto(value);
        if (!email) break;
        ev.attendees.push({
          email,
          ...(line.params.CN ? { name: line.params.CN } : {}),
          ...(line.params.ROLE === "OPT-PARTICIPANT" ? { optional: true } : {}),
          ...(line.params.PARTSTAT ? { status: line.params.PARTSTAT.toUpperCase() } : {}),
        });
        break;
      }
      default:
        break;
    }
  }

  if (!ev.uid || !start) return null;
  const endMs = end?.ms ?? (durationMs !== null ? start.ms + durationMs : null);
  return {
    uid: ev.uid,
    ...(method ? { method } : {}),
    ...(ev.sequence !== undefined ? { sequence: ev.sequence } : {}),
    summary: ev.summary?.trim() || "(untitled meeting)",
    ...(ev.description ? { description: ev.description } : {}),
    ...(ev.location ? { location: ev.location } : {}),
    startMs: start.ms,
    // a missing DTEND means "same instant" for a point event; give an all-day
    // invite the whole day so the timeline does not draw a zero-width block
    endMs: endMs ?? start.ms + (start.allDay ? 24 * 3_600_000 : 30 * 60_000),
    allDay: start.allDay,
    ...(start.tzid ? { tzid: start.tzid } : {}),
    ...(ev.rrule ? { rrule: ev.rrule } : {}),
    ...(ev.organizer ? { organizer: ev.organizer } : {}),
    attendees: ev.attendees,
    ...(ev.status ? { status: ev.status } : {}),
  };
}

/**
 * Which occurrence of an invitation is worth judging.
 *
 * A series document can carry the MASTER occurrence, whose DTSTART is the
 * series' ORIGINAL start — often months in the past. Judged as-is, the card
 * says "already happened", slices a day nobody cares about, and an RSVP lands
 * on a dead instance while every upcoming one stays unanswered. With an RRULE
 * and a start already behind us, the anchor moves to now so the calendar
 * lookup finds the occurrence that still matters.
 */
export function inviteAnchorMs(
  inv: Pick<ParsedInvite, "startMs" | "rrule">,
  nowMs: number,
): number {
  return inv.rrule && inv.startMs < nowMs ? nowMs : inv.startMs;
}

/** "Weekly on Friday" from an RRULE, for the card. Only the shapes calendars
 * actually produce; anything exotic falls back to the frequency alone. */
export function describeRrule(rrule: string | undefined): string | undefined {
  if (!rrule) return undefined;
  const parts: Record<string, string> = {};
  for (const kv of rrule.split(";")) {
    const [k, v] = kv.split("=");
    if (k && v) parts[k.toUpperCase()] = v;
  }
  const freq = (parts.FREQ ?? "").toUpperCase();
  const every = Number(parts.INTERVAL ?? 1);
  const days: Record<string, string> = {
    MO: "Monday",
    TU: "Tuesday",
    WE: "Wednesday",
    TH: "Thursday",
    FR: "Friday",
    SA: "Saturday",
    SU: "Sunday",
  };
  const byDay = (parts.BYDAY ?? "")
    .split(",")
    .map((d) => days[d.replace(/^[-+]?\d/, "").toUpperCase()])
    .filter(Boolean)
    .join(", ");
  const base =
    freq === "DAILY"
      ? every > 1
        ? `every ${every} days`
        : "daily"
      : freq === "WEEKLY"
        ? every > 1
          ? `every ${every} weeks`
          : "weekly"
        : freq === "MONTHLY"
          ? every > 1
            ? `every ${every} months`
            : "monthly"
          : freq === "YEARLY"
            ? "yearly"
            : freq
              ? freq.toLowerCase()
              : "";
  if (!base) return undefined;
  return byDay ? `${base} on ${byDay}` : base;
}

/* ============================================================
 * Fetching the .ics out of a thread
 * ============================================================ */

function isCalendarPart(part: gmail_v1.Schema$MessagePart): boolean {
  const mime = (part.mimeType ?? "").toLowerCase();
  if (mime.startsWith("text/calendar") || mime === "application/ics") return true;
  return /\.ics$/i.test(part.filename ?? "");
}

/** Depth-first walk for the calendar part of one message. */
function findCalendarPart(
  part: gmail_v1.Schema$MessagePart | undefined,
): gmail_v1.Schema$MessagePart | null {
  if (!part) return null;
  if (isCalendarPart(part) && (part.body?.data || part.body?.attachmentId)) return part;
  for (const child of part.parts ?? []) {
    const hit = findCalendarPart(child);
    if (hit) return hit;
  }
  return null;
}

export interface ThreadIcs {
  ics: string;
  messageId: string;
  /** the message the invite arrived in (epoch ms) */
  ts: number;
}

/**
 * The calendar payload of a thread, taken from its NEWEST message that has
 * one — a rescheduled meeting sends a second invite into the same thread and
 * the latest one is the truth.
 */
export async function extractThreadIcs(
  gmail: GmailClient,
  threadId: string,
): Promise<ThreadIcs | null> {
  const thread = (await gmail.users.threads.get({ userId: "me", id: threadId, format: "full" }))
    .data;
  const messages = [...(thread.messages ?? [])].sort(
    (a, b) => Number(b.internalDate ?? 0) - Number(a.internalDate ?? 0),
  );
  for (const msg of messages) {
    const part = findCalendarPart(msg.payload);
    if (!part || !msg.id) continue;
    let b64 = part.body?.data ?? "";
    if (!b64 && part.body?.attachmentId) {
      // Call it as a MEMBER, never through a detached reference: googleapis
      // methods read `this.context`, so `const get = …attachments.get; get(…)`
      // throws "Cannot read properties of undefined (reading 'context')".
      const attachments = gmail.users.messages?.attachments;
      if (!attachments?.get) continue;
      const att = await attachments.get({
        userId: "me",
        messageId: msg.id,
        id: part.body.attachmentId,
      });
      b64 = att.data.data ?? "";
    }
    if (!b64) continue;
    const ics = Buffer.from(b64, "base64url").toString("utf8");
    if (!/BEGIN:VEVENT/i.test(ics)) continue;
    return { ics, messageId: msg.id, ts: Number(msg.internalDate ?? 0) };
  }
  return null;
}
