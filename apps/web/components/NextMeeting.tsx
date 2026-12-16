"use client";

import { useEffect, useRef, useState } from "react";

/* ============================================================
 * NextMeeting — the header's calendar corner: current time, the
 * next meeting with a live countdown, and a one-click Join that
 * opens Google Meet. Click the chip for today's remaining agenda.
 * Read-only; polls /api/calendar/next once a minute.
 * ============================================================ */

interface CalEvent {
  id: string;
  title: string;
  startMs: number;
  endMs: number;
  allDay: boolean;
  meetUrl?: string;
}

interface CalState {
  connected: boolean;
  needsReconnect?: boolean;
  /** the Calendar API is switched off in the Google Cloud project */
  apiDisabled?: boolean;
  enableUrl?: string;
  events: CalEvent[];
}

function hhmm(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** "in 12m" / "in 1h 05m" / "now" (already started) */
function untilLabel(startMs: number, endMs: number, now: number): string {
  if (now >= startMs && now < endMs) return "now";
  const m = Math.max(0, Math.round((startMs - now) / 60_000));
  if (m < 60) return `in ${m}m`;
  return `in ${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

export default function NextMeeting() {
  const [cal, setCal] = useState<CalState | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch("/api/calendar/next")
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (alive && j) setCal(j as CalState);
        })
        .catch(() => {});
    void load();
    // A hidden tab keeps paying a Calendar events.list plus a credential
    // decrypt every minute for something nobody can see; the countdown is
    // recomputed locally by `tick` anyway. Refresh on the way back instead.
    const poll = setInterval(() => {
      if (!document.hidden) void load();
    }, 60_000);
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      clearInterval(poll);
      clearInterval(tick);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  // click-away closes the agenda dropdown
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  if (!cal?.connected) return null;

  // Two different 403s, two different fixes. Telling someone to reconnect when
  // the API is off in the Cloud project is a loop that never closes.
  if (cal.apiDisabled) {
    return (
      <a
        className="calchip calchip-warn"
        href={cal.enableUrl ?? "https://console.cloud.google.com/apis/library/calendar-json.googleapis.com"}
        target="_blank"
        rel="noreferrer"
        title="Google Calendar API is switched off in your Google Cloud project. Open the console and enable it, then reload"
      >
        ⚠ Enable Calendar API in Google Cloud
      </a>
    );
  }

  if (cal.needsReconnect) {
    return (
      <a className="calchip calchip-warn" href="/connections" title="The calendar needs one more Google permission — reconnect Google on Connections">
        ⟳ Calendar: reconnect Google
      </a>
    );
  }

  const upcoming = cal.events.filter((e) => !e.allDay && e.endMs > now);
  const next = upcoming[0];
  const endOfToday = new Date(now);
  endOfToday.setHours(23, 59, 59, 999);
  const today = upcoming.filter((e) => e.startMs <= endOfToday.getTime());
  const soon = next && next.startMs - now < 5 * 60_000 && next.endMs > now;

  return (
    <div className="calbox" ref={boxRef}>
      <button className={"calchip" + (soon ? " calchip-soon" : "")} onClick={() => setOpen((v) => !v)} title="Today's meetings">
        <span className="calclock">{hhmm(now)}</span>
        {next ? (
          <>
            <span className="calsep">·</span>
            <span className="caltitle">{next.title}</span>
            <span className="calwhen">{untilLabel(next.startMs, next.endMs, now)}</span>
          </>
        ) : (
          <span className="calfree">no meetings</span>
        )}
      </button>
      {next?.meetUrl && (
        <button
          className="primary caljoin"
          onClick={() => window.open(next.meetUrl, "_blank", "noopener")}
          title={`Join “${next.title}” (${hhmm(next.startMs)})`}
        >
          Join
        </button>
      )}
      {open && (
        <div className="calmenu glass">
          <div className="flowlabel">Today</div>
          {today.length === 0 && <div className="calfree" style={{ padding: "6px 0" }}>Nothing else today</div>}
          {today.map((e) => (
            <div key={e.id} className="calrow">
              <span className="caltime">{hhmm(e.startMs)}</span>
              <span className="caltitle">{e.title}</span>
              <span className="calwhen">{untilLabel(e.startMs, e.endMs, now)}</span>
              {e.meetUrl ? (
                <button className="small caljoin-sm" onClick={() => window.open(e.meetUrl, "_blank", "noopener")}>
                  Join
                </button>
              ) : (
                // no call to join: say so in the same slot, so the row keeps
                // its alignment and offers no action where there is none
                <span className="calnocall">(no call)</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
