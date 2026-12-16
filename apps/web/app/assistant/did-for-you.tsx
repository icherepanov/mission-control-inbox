"use client";

import { useEffect, useState } from "react";
import type { AssistantAction } from "@mission-control/db";
import MicButton from "@/components/MicButton";
import SourceIcon from "@/components/SourceIcon";
import { api } from "@/lib/api-client";

const DID: Record<AssistantAction["kind"], string> = {
  email: "Cleared email",
  linear: "Cleared Linear notification",
  backlog: "Moved to Backlog",
  rule: "Plan ran by itself",
};

/* What the assistant did by itself today and yesterday, each one with a way
 * to say it was wrong. A note is kept as a correction every later brief
 * applies, and the card comes back. */
export default function DidForYou({ actions }: { actions: AssistantAction[] }) {
  /* "Today", "Yesterday" and the times are in the browser's time zone.
   * Rendered on the server they would come out in UTC, React would find the
   * text different on load and re-render the whole page, which drops the
   * dark theme from <html>. So the list renders in the browser. */
  const [today, setToday] = useState<number | null>(null);
  useEffect(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    setToday(d.getTime());
  }, []);
  const groups: [string, AssistantAction[]][] =
    today === null
      ? []
      : [
          ["Today", actions.filter((a) => a.at >= today)],
          ["Yesterday", actions.filter((a) => a.at < today && a.at >= today - 86_400_000)],
        ];
  return (
    <div className="pagecard" data-testid="did-for-you">
      <h2>What I did for you</h2>
      <div className="hint">
        Everything I closed or moved without asking. If one is wrong, press Not right? and tell me why, by voice or
        typing. It comes back to your list, and the briefs I write from then on use what you said.
      </div>
      {groups.map(([label, list]) => (
        <div key={label}>
          <div className="qsec">
            {label} · {list.length}
          </div>
          {list.length === 0 ? (
            <div className="hint">Nothing.</div>
          ) : (
            list.map((a, i) => <Row key={`${a.itemId ?? "x"}-${a.at}-${i}`} a={a} />)
          )}
        </div>
      ))}
    </div>
  );
}

function Row({ a }: { a: AssistantAction }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [reply, setReply] = useState("");

  const send = async (text: string) => {
    if (!text.trim()) return;
    setState("sending");
    try {
      const r = await api<{ reopened?: boolean }>("/api/assist/feedback", {
        body: { itemId: a.itemId, kind: a.kind, title: a.title, why: a.why, note: text },
        fallback: "Could not save that",
      });
      setReply(r.reopened ? "Noted, and it is back in your list." : "Noted.");
      setState("sent");
    } catch (e) {
      setReply(e instanceof Error ? e.message : "Could not save that");
      setState("error");
    }
  };

  const time = new Date(a.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return (
    <div className="did-row" data-testid="did-row">
      <div className="did-main">
        {/* the source's mark says what was cleared; a move or a rule says it in words */}
        <span className="did-kind" title={DID[a.kind]}>
          {a.source ? <SourceIcon source={a.source} size={14} /> : null}
          {a.kind === "backlog" || a.kind === "rule" ? <span>{DID[a.kind]}</span> : null}
        </span>
        <span className="did-title">
          {a.url ? (
            <a href={a.url} target="_blank" rel="noreferrer">
              {a.title ?? "(untitled)"}
            </a>
          ) : (
            (a.title ?? "(untitled)")
          )}
        </span>
        {a.why && <span className="did-why">{a.why}</span>}
        <span className="did-time">{time}</span>
        {state === "sent" ? (
          <span className="did-done">{reply}</span>
        ) : (
          <button className="small ghost" onClick={() => setOpen((v) => !v)} data-testid="did-wrong">
            Not right?
          </button>
        )}
      </div>
      {open && state !== "sent" && (
        <div className="did-note">
          <MicButton label="Say it" hint="What should I have done?" onText={(t) => send(t)} />
          <input
            className="did-input"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void send(note);
            }}
            placeholder="Or type: what should I have done?"
            data-testid="did-input"
          />
          <button className="small" disabled={!note.trim() || state === "sending"} onClick={() => void send(note)}>
            {state === "sending" ? "Saving…" : "Send"}
          </button>
          {state === "error" && <span className="syncfail">{reply}</span>}
        </div>
      )}
    </div>
  );
}
