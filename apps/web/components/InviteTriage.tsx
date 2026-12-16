"use client";

import { useRef, useState } from "react";
import type { FeedCard } from "@/lib/types";
import { postPanel, useCardPanel } from "@/lib/use-card-panel";
import { api } from "@/lib/api-client";

/* ============================================================
 * Meeting invitations, answered where they arrive.
 *
 * An invite mail on its own says nothing about whether the time
 * works. This panel puts the proposed slot back in the context of
 * the owner's actual day — what runs before it, what runs after,
 * what it collides with — and then answers it: Yes / Maybe / No
 * write straight to Google Calendar (the organizer gets notified,
 * exactly as if the buttons in Gmail were used), or propose a real
 * free slot with a reply the owner reads before it is sent.
 * ============================================================ */

interface InviteAttendeeWire {
  email: string;
  name?: string;
  optional?: boolean;
  status?: string;
}

interface InviteWire {
  uid: string;
  summary: string;
  startMs: number;
  endMs: number;
  allDay: boolean;
  location?: string;
  tzid?: string;
  repeats?: string;
  organizer?: { email: string; name?: string };
  attendees: InviteAttendeeWire[];
  method?: string;
  cancelled?: boolean;
}

interface DayEventWire {
  id: string;
  title: string;
  startMs: number;
  endMs: number;
  allDay: boolean;
  meetUrl?: string;
  eventUrl?: string;
  myResponse?: string;
}

interface InviteState {
  invite: InviteWire | null;
  event: { id: string; eventUrl?: string; meetUrl?: string; myResponse?: string } | null;
  day: DayEventWire[];
  conflicts: { id: string; title: string; startMs: number; endMs: number }[];
  myResponse: string | null;
  optional: boolean;
  needsReconnect?: boolean;
  /** the Calendar API is off in the Google Cloud project (a different fix) */
  apiDisabled?: boolean;
  enableUrl?: string;
  /** the viewer's own first name, for signing a proposed-time reply */
  signature?: string;
}

type Answer = "accepted" | "declined" | "tentative";

const browserTz = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

const hhmm = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

const dayLabel = (ms: number) =>
  new Date(ms).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });

/** An all-day invite carries a calendar DATE (UTC midnight by construction),
 * not an instant — read it back in UTC or every viewer west of UTC sees the
 * day before. */
const utcDayLabel = (ms: number) =>
  new Date(ms).toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

const inviteDayLabel = (inv: { startMs: number; allDay: boolean }) =>
  inv.allDay ? utcDayLabel(inv.startMs) : dayLabel(inv.startMs);

function durationLabel(startMs: number, endMs: number): string {
  const m = Math.max(0, Math.round((endMs - startMs) / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

/** "today" / "tomorrow" / "in 3 days" — how much room there is to decide.
 * An all-day start is a UTC date, so it is compared against UTC midnight
 * rather than the viewer's own midnight. */
function whenLabel(startMs: number, now: number, allDay = false): string {
  const startOfDay = allDay
    ? startMs
    : new Date(startMs).setHours(0, 0, 0, 0);
  const today = allDay
    ? Date.UTC(new Date(now).getFullYear(), new Date(now).getMonth(), new Date(now).getDate())
    : new Date(now).setHours(0, 0, 0, 0);
  const days = Math.round((startOfDay - today) / 86_400_000);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  if (days < 0) return `${Math.abs(days)} days ago`;
  return `in ${days} days`;
}

const ANSWER_LABEL: Record<string, string> = {
  accepted: "Going",
  declined: "Not going",
  tentative: "Maybe",
  needsAction: "No answer yet",
};

export default function InviteTriage({
  c,
  onToast,
  onHandled,
}: {
  c: FeedCard;
  onToast: (m: string) => void;
  onHandled: () => void;
}) {
  const { data, patch } = useCardPanel<InviteState>("invite", c, async (signal) => {
    const j = await postPanel<InviteState>(
      "/api/calendar/invite",
      { itemId: c.id, tz: browserTz() },
      signal,
    );
    // "not an invitation" is a real answer worth remembering; a failed call
    // throws inside postPanel and stays out of the cache so it can retry
    return j?.invite ? j : null;
  });
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [busy, setBusy] = useState<Answer | "send" | null>(null);
  const [proposeOpen, setProposeOpen] = useState(false);
  const [slots, setSlots] = useState<{ startMs: number; endMs: number }[] | null>(null);
  /** why the slot search produced nothing — an empty list and a failed call
   * must not both read as "your calendar is full" */
  const [slotsError, setSlotsError] = useState<string | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [draft, setDraft] = useState("");
  const [sent, setSent] = useState(false);
  const draftRef = useRef<HTMLTextAreaElement>(null);

  // nothing to show until the .ics is parsed; silent when the mail turns out
  // not to be an invitation at all
  if (data === undefined) return <div className="routechip routechip-thinking">Reading the invitation…</div>;
  if (!data?.invite) return null;

  const inv = data.invite;
  const now = Date.now();
  const current = answer ?? (data.myResponse as Answer | null) ?? null;
  const conflicts = data.conflicts ?? [];
  const past = inv.endMs < now;
  /** the invite is readable but the calendar is not: no verdict, no day, no RSVP */
  const calendarBlind = !!data.needsReconnect || !!data.apiDisabled;

  const rsvp = async (response: Answer) => {
    if (data.apiDisabled) {
      onToast("Google Calendar API is off in the Cloud project — enable it, then answer from here");
      return;
    }
    if (data.needsReconnect) {
      onToast("Reconnect Google on Connections to answer invites from here");
      return;
    }
    if (!data.event?.id) {
      onToast("This invite isn't on your calendar yet — open it in Google Calendar");
      return;
    }
    setBusy(response);
    try {
      await api("/api/calendar/rsvp", {
        body: { eventId: data.event.id, response, itemId: c.id },
        fallback: "Could not send the answer",
      });
      setAnswer(response);
      // the answer IS the truth now — keep it across a j/k round trip
      patch({ ...data, myResponse: response });
      onToast(
        response === "accepted"
          ? `Accepted — ${inv.organizer?.name ?? "the organizer"} has been notified`
          : response === "declined"
            ? `Declined — ${inv.organizer?.name ?? "the organizer"} has been notified`
            : "Marked Maybe",
      );
      // answering the invite IS the work on this card
      onHandled();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not send the answer");
    } finally {
      setBusy(null);
    }
  };

  const openPropose = async () => {
    setProposeOpen((v) => !v);
    if (slots) return;
    try {
      const r = await fetch("/api/calendar/slots", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          // an all-day invite is 24h long, which the route rejects outright —
          // ask for a normal meeting-sized replacement instead
          durationMs: inv.allDay
            ? 60 * 60_000
            : Math.min(4 * 3_600_000, Math.max(15 * 60_000, inv.endMs - inv.startMs)),
          fromMs: Math.max(now, inv.startMs - 3 * 24 * 3_600_000),
          tz: browserTz(),
          count: 4,
        }),
      });
      const j = (await r.json().catch(() => ({}))) as {
        slots?: { startMs: number; endMs: number }[];
        error?: string;
        needsReconnect?: boolean;
        apiDisabled?: boolean;
      };
      if (!r.ok || j.needsReconnect || j.apiDisabled) {
        setSlotsError(
          j.apiDisabled
            ? "Google Calendar API is off in the Cloud project, so openings can't be read."
            : j.needsReconnect
              ? "Reconnect Google on Connections to read your openings."
              : (j.error ?? "Couldn't read your calendar."),
        );
        setSlots([]);
        return;
      }
      setSlotsError(null);
      setSlots(j.slots ?? []);
    } catch {
      setSlotsError("Couldn't read your calendar.");
      setSlots([]);
    }
  };

  /** the reply text, composed from the picked openings — editable before it
   * goes anywhere. Plain and short: no em dashes, no
   * apologising, the alternative stated as a time. */
  const composeDraft = (indexes: number[]) => {
    if (!slots) return "";
    const chosen = indexes.map((i) => slots[i]).filter(Boolean);
    const first = inv.organizer?.name?.split(/\s+/)[0];
    const clash = conflicts[0];
    const times = chosen.map((s) => `${dayLabel(s.startMs)} at ${hhmm(s.startMs)}`).join(" or ");
    // an all-day invite has no clock time — naming one would state something
    // the invitation never said
    const when = inv.allDay
      ? inviteDayLabel(inv)
      : `${hhmm(inv.startMs)} on ${dayLabel(inv.startMs)}`;
    const reason = clash
      ? `${when} runs into ${clash.title} on my side`
      : `${when} doesn't work on my side`;
    const fits = chosen.length > 1 ? "Either works for me." : "That works for me.";
    return [
      first ? `${first},` : "Hi,",
      "",
      times
        ? `${reason}. Could we do ${times} instead? ${fits} Send a new invite and I'll accept.`
        : `${reason}. Could we find another time?`,
      "",
      data.signature ?? "",
    ]
      .join("\n")
      .trimEnd();
  };

  const togglePick = (i: number) => {
    const next = picked.includes(i) ? picked.filter((x) => x !== i) : [...picked, i].slice(-2);
    setPicked(next);
    setDraft(composeDraft(next));
  };

  const sendProposal = async () => {
    const body = (draftRef.current?.value ?? draft).trim();
    if (!body) return;
    setBusy("send");
    try {
      const j = await api<{ to?: string }>("/api/gmail/send", {
        // a new-time proposal is for the organizer, not every attendee
        body: { itemId: c.id, body, replyAll: false },
        fallback: "Send failed",
      });
      setSent(true);
      onToast(`Proposal sent to ${j.to ?? inv.organizer?.email ?? "the organizer"}`);
      // asked for another time = not attending as scheduled, so the answer on
      // the calendar becomes Maybe rather than silence. Mirror rsvp(): only a
      // CONFIRMED write flips the UI and the panel cache, so undo (Z) never
      // remounts the panel on an answer that was not saved.
      if (data.event?.id && current !== "tentative") {
        const rsvpRes = await fetch("/api/calendar/rsvp", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ eventId: data.event.id, response: "tentative", itemId: c.id }),
        }).catch(() => null);
        if (rsvpRes?.ok) {
          patch({ ...data, myResponse: "tentative" });
          setAnswer("tentative");
        }
      }
      onHandled();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Send failed");
    } finally {
      setBusy(null);
    }
  };

  /** the day, with the invite itself slotted in where it would land */
  const timeline = [
    ...data.day.map((e) => ({ ...e, isInvite: false })),
    {
      id: "__invite",
      title: inv.summary,
      startMs: inv.startMs,
      endMs: inv.endMs,
      allDay: inv.allDay,
      isInvite: true,
      meetUrl: undefined,
      eventUrl: undefined,
      myResponse: undefined,
    },
  ].sort((a, b) => a.startMs - b.startMs);

  const guests = inv.attendees.length;

  return (
    <div className="invite">
      <div className="invhead">
        <span className="invtag">
          {inv.cancelled ? "Cancelled" : inv.method === "COUNTER" ? "New time proposed" : "Invitation"}
        </span>
        <span className="invwhen">
          {inv.allDay
            ? `${inviteDayLabel(inv)} · all day`
            : `${inviteDayLabel(inv)} · ${hhmm(inv.startMs)}–${hhmm(inv.endMs)} · ${durationLabel(inv.startMs, inv.endMs)}`}
        </span>
        <span className="invfaint">{whenLabel(inv.startMs, now, inv.allDay)}</span>
        {inv.repeats && <span className="invfaint">· {inv.repeats}</span>}
      </div>

      <div className="invmeta">
        {inv.organizer && (
          <span>
            from <b>{inv.organizer.name ?? inv.organizer.email}</b>
          </span>
        )}
        {guests > 0 && <span>· {guests} guest{guests === 1 ? "" : "s"}</span>}
        {data.optional && <span className="invopt">· optional for you</span>}
        {data.event?.eventUrl && (
          <a href={data.event.eventUrl} target="_blank" rel="noreferrer" className="invlink">
            open in Calendar ↗
          </a>
        )}
      </div>

      {/* Without calendar access the app knows the invite but not the day
          around it — say that instead of drawing an empty, reassuring day. */}
      {calendarBlind && (
        <div className="invverdict invverdict-clash">
          Can&apos;t see your calendar yet —{" "}
          {data.apiDisabled ? (
            <>
              <a
                href={
                  data.enableUrl ??
                  "https://console.cloud.google.com/apis/library/calendar-json.googleapis.com"
                }
                target="_blank"
                rel="noreferrer"
                className="invlink"
                style={{ marginLeft: 0 }}
              >
                enable the Google Calendar API
              </a>{" "}
              in the Cloud project to check this time against your day.
            </>
          ) : (
            <>
              <a href="/connections" className="invlink" style={{ marginLeft: 0 }}>
                reconnect Google
              </a>{" "}
              to check this time against your day and answer from here.
            </>
          )}
        </div>
      )}

      {/* the verdict, before any scrolling: does this time actually work */}
      {calendarBlind ? null : conflicts.length > 0 ? (
        <div className="invverdict invverdict-clash">
          Clashes with{" "}
          {conflicts
            .map((x) => `${x.title} (${hhmm(x.startMs)}–${hhmm(x.endMs)})`)
            .join(", ")}
        </div>
      ) : (
        <div className="invverdict invverdict-free">
          {inv.allDay ? "Nothing booked against it" : `${hhmm(inv.startMs)}–${hhmm(inv.endMs)} is free`}
        </div>
      )}

      {/* the day around it — what runs before, what runs after */}
      <div className="invday" hidden={calendarBlind}>
        <div className="flowlabel">{inviteDayLabel(inv)}</div>
        {timeline.map((e) => (
          <div
            key={e.id}
            className={
              "invrow" +
              (e.isInvite ? " invrow-this" : "") +
              (!e.isInvite &&
              !e.allDay &&
              !inv.allDay &&
              e.startMs < inv.endMs &&
              inv.startMs < e.endMs
                ? " invrow-clash"
                : "")
            }
          >
            <span className="invtime">
              {e.allDay ? "all day" : `${hhmm(e.startMs)}–${hhmm(e.endMs)}`}
            </span>
            <span className="invtitle">{e.title}</span>
            {e.isInvite && <span className="invthis">this invite</span>}
            {!e.isInvite && e.myResponse === "tentative" && (
              <span className="invfaint">maybe</span>
            )}
          </div>
        ))}
        {timeline.length === 1 && (
          <div className="invfaint">Nothing else on the calendar that day</div>
        )}
      </div>

      {data.needsReconnect && (
        <div className="invverdict invverdict-clash">
          Google needs one more permission to answer invites —{" "}
          <a href="/connections" className="invlink">
            reconnect Google
          </a>
        </div>
      )}

      {/* the answer */}
      <div className="invactions">
        <span className="invanswer">
          {current ? ANSWER_LABEL[current] ?? current : "No answer yet"}
          {past && " · already happened"}
        </span>
        <button
          className={"small" + (current === "accepted" ? " primary" : "")}
          disabled={!!busy}
          onClick={() => rsvp("accepted")}
        >
          {busy === "accepted" ? "…" : "Yes"}
        </button>
        <button
          className={"small" + (current === "tentative" ? " primary" : "")}
          disabled={!!busy}
          onClick={() => rsvp("tentative")}
        >
          {busy === "tentative" ? "…" : "Maybe"}
        </button>
        <button
          className={"small" + (current === "declined" ? " primary" : "")}
          disabled={!!busy}
          onClick={() => rsvp("declined")}
        >
          {busy === "declined" ? "…" : "No"}
        </button>
        <button className="ghost small invpropose" onClick={openPropose}>
          Propose another time {proposeOpen ? "⏶" : "⏷"}
        </button>
      </div>

      {proposeOpen && (
        <div className="invpanel">
          {slots === null && <div className="invfaint">Finding openings in your calendar…</div>}
          {slots?.length === 0 && (
            <div className="invfaint">
              {slotsError ??
                "No free slot in working hours over the next two weeks — reply by hand below."}
            </div>
          )}
          {!!slots?.length && (
            <>
              <div className="flowlabel">Your free slots — pick one or two</div>
              <div className="invslots">
                {slots.map((s, i) => (
                  <button
                    key={s.startMs}
                    className={"invslot" + (picked.includes(i) ? " invslot-on" : "")}
                    onClick={() => togglePick(i)}
                  >
                    {dayLabel(s.startMs)} · {hhmm(s.startMs)}
                  </button>
                ))}
              </div>
            </>
          )}
          <textarea
            ref={draftRef}
            className="invdraft"
            rows={6}
            value={draft}
            placeholder="Pick a slot above, or write the reply yourself"
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="invsendrow">
            <button
              className="primary small"
              disabled={busy === "send" || sent || !draft.trim()}
              onClick={sendProposal}
            >
              {sent ? "Sent ✓" : busy === "send" ? "Sending…" : "Send reply & mark Maybe"}
            </button>
            <span className="invfaint">
              goes to {inv.organizer?.name ?? inv.organizer?.email ?? "the organizer"} — nothing
              is sent until you press this
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
