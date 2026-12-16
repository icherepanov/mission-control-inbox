"use client";

import { useState } from "react";
import { api } from "@/lib/api-client";

/* ============================================================
 * Inbox auto-clear — the ONE place a person decides whether Mission
 * Control may mark things read in their own source inboxes.
 *
 * Off (the default for everyone): every Linear
 * notification and every email is a card, and the app writes nothing
 * back on its own. Done on a card still syncs, because that is the
 * person acting. On: the notifications the app turns into cards are
 * marked read at the source and the named noise is cleared, every write
 * recorded in the audit log.
 * ============================================================ */

type Source = "linear" | "gmail";

const ROWS: { key: Source; label: string; on: string; off: string }[] = [
  {
    key: "linear",
    label: "Let Mission Control manage my Linear inbox",
    on: "Low-priority noise (reactions, resolved threads, bot updates, completions you are not assigned to) is archived in Linear for you (it stays under Archive there), each clear recorded with its rule. Real notifications stay in your Linear inbox until you handle them: Done here archives them there, Wait snoozes them there until the same time, and reading or archiving them there clears the card here.",
    off: "Every Linear notification is a card here and nothing is marked read in Linear unless you press Done. Reading a notification in Linear still clears its card here.",
  },
  {
    key: "gmail",
    label: "Auto-clear routine email",
    on: "Calendar replies, receipts, newsletters and mail the AI read and found nothing pending in are marked read in Gmail and resolved here. The veto floor (security, money, VIPs, teammates) is never cleared.",
    off: "Every email is a card here and nothing is marked read in Gmail unless you press Done.",
  },
];

export default function AutoClearSettings({
  initial,
  connected,
  triageGroom,
}: {
  initial: Record<Source, boolean>;
  connected: Record<Source, boolean>;
  /** the Linear triage-grooming switch (moves not-ready tickets to Backlog) */
  triageGroom?: boolean;
}) {
  const [groomOn, setGroomOn] = useState<boolean>(!!triageGroom);
  const [groomBusy, setGroomBusy] = useState(false);
  const toggleGroom = async () => {
    const next = !groomOn;
    setGroomBusy(true);
    setError(null);
    setNote(null);
    try {
      await api("/api/profile", {
        method: "PUT",
        body: { prefs: { triageGroom: next } },
        fallback: "Could not save",
      });
      setGroomOn(next);
      setNote(
        next
          ? "On. Every sync moves subtasks and unprioritised tickets from Triage to Backlog, each move recorded with its reason."
          : "Off. Triage is left as it is.",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save");
    } finally {
      setGroomBusy(false);
    }
  };
  const [values, setValues] = useState<Record<Source, boolean>>(initial);
  const [busy, setBusy] = useState<Source | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggle = async (key: Source) => {
    const next = { ...values, [key]: !values[key] };
    setBusy(key);
    setError(null);
    setNote(null);
    try {
      await api("/api/profile", {
        method: "PUT",
        // both keys every time: the profile merge replaces the object whole,
        // and an explicit false is what "I chose off" looks like in the data
        body: { prefs: { autoClear: next } },
        fallback: "Could not save",
      });
      setValues(next);
      setNote(
        next[key]
          ? "On. From the next sync this source is cleared for you; every clear is recorded with its rule."
          : "Off. Nothing will be marked read there on your behalf from now on.",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="pagecard" id="autoclear">
      <h2>Inbox auto-clear</h2>
      <div className="hint">
        Off by default. Ranking and grouping work either way; this only decides whether the app
        may mark things read in your own inbox without you.
      </div>
      <div className="acrows">
        {ROWS.map((row) => {
          const on = values[row.key];
          return (
            <label key={row.key} className={"acrow" + (on ? " on" : "")}>
              <input
                type="checkbox"
                role="switch"
                aria-checked={on}
                checked={on}
                disabled={busy !== null}
                onChange={() => void toggle(row.key)}
                data-autoclear={row.key}
              />
              <span className="acbody">
                <span className="aclabel">
                  {row.label}
                  {!connected[row.key] && <span className="acnote">not connected yet</span>}
                </span>
                <span className="achelp">{on ? row.on : row.off}</span>
              </span>
              <span className="acstate">{busy === row.key ? "saving…" : on ? "On" : "Off"}</span>
            </label>
          );
        })}
        {triageGroom !== undefined && (
          <label className={"acrow" + (groomOn ? " on" : "")}>
            <input
              type="checkbox"
              role="switch"
              aria-checked={groomOn}
              checked={groomOn}
              disabled={groomBusy || !connected.linear}
              onChange={() => void toggleGroom()}
              data-autoclear="triage-groom"
            />
            <span className="acbody">
              <span className="aclabel">
                Groom Linear triage automatically
                {!connected.linear && <span className="acnote">not connected yet</span>}
              </span>
              <span className="achelp">
                {groomOn
                  ? "Tickets that are not ready to route leave Triage for Backlog on every sync: subtasks (the parent is what gets routed) and tickets with no priority yet. A ticket filed in the last 15 minutes or due within a week stays. A ticket is moved at most once. Today's and yesterday's moves are listed on the Assistant page."
                  : "Triage is left as it is."}
              </span>
            </span>
            <span className="acstate">{groomBusy ? "saving…" : groomOn ? "On" : "Off"}</span>
          </label>
        )}
      </div>
      {note && <div className="hint acok">{note}</div>}
      {error && <div className="hint acerr">{error}</div>}
    </div>
  );
}
