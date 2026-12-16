"use client";

import { useEffect, useRef, useState } from "react";
import { applyTextScale, pct, readTextScale, stepTextScale, TEXT_STEPS } from "@/lib/text-size";

/* ============================================================
 * The header's single control: the person's Google avatar. Its menu holds
 * Sync, theme, text size, the settings pages, this person's own data and
 * sign-out.
 * ============================================================ */

export interface Me {
  email: string;
  name: string | null;
  image: string | null;
}

export default function ProfileMenu({
  me,
  themeMode,
  syncing,
  isOwner,
  isAdmin = false,
  onSync,
  onCycleTheme,
  notifyLabel,
  onCycleNotify,
}: {
  me: Me;
  themeMode: string;
  /** how new cards in Needs you are announced on this device (S) */
  notifyLabel: string;
  onCycleNotify: () => void;
  syncing: boolean;
  /** the instance owner: sees the Workspace entry like an admin */
  isOwner: boolean;
  /** workspace admin: members, roles, invitations */
  isAdmin?: boolean;
  onSync: () => void;
  onCycleTheme: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  /* text size: read when the menu opens, and kept in step with the
   * keyboard (Shift+E / Shift+A fire mc:text-scale from the stage) */
  const [scale, setScale] = useState(1);
  useEffect(() => {
    setScale(readTextScale());
    const on = (e: Event) => setScale((e as CustomEvent<number>).detail);
    window.addEventListener("mc:text-scale", on);
    return () => window.removeEventListener("mc:text-scale", on);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const initials = (me.name ?? me.email)
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase())
    .join("");

  const run = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };

  return (
    <div className="pm" ref={ref}>
      <button
        className={"pm-avatar" + (syncing ? " syncing" : "")}
        onClick={() => setOpen((v) => !v)}
        title={me.email}
        aria-label="Account and settings"
      >
        {me.image ? (

          <img src={me.image} alt="" referrerPolicy="no-referrer" />
        ) : (
          <span className="pm-initials">{initials || "·"}</span>
        )}
      </button>

      {open && (
        <div className="pm-menu glass">
          <div className="pm-head">
            <div className="pm-name">{me.name ?? me.email.split("@")[0]}</div>
            <div className="pm-email">{me.email}</div>
          </div>
          <button className="pm-item" onClick={run(onSync)} disabled={syncing}>
            <span>Sync now</span>
            {syncing ? <span className="pm-hint">syncing…</span> : <span className="pm-hint">refresh feed</span>}
          </button>
          <button className="pm-item" onClick={run(onCycleTheme)}>
            <span>Appearance</span>
            <span className="pm-hint">{themeMode[0].toUpperCase() + themeMode.slice(1)}</span>
          </button>
          {/* the click is the gesture the browser needs to ask for permission */}
          <button className="pm-item" data-testid="notify-mode" onClick={run(onCycleNotify)} title="When something new needs you">
            <span>Notifications</span>
            <span className="pm-hint">
              {notifyLabel} <span className="kbd">S</span>
            </span>
          </button>
          {/* not a button: its two buttons change the size and keep the
              menu open, so you see the text change under your thumb */}
          <div className="pm-item pm-textsize" role="group" aria-label="Text size">
            <span>Text size</span>
            <span className="pm-steps">
              <button
                className="pm-step"
                aria-label="Smaller text"
                title="Smaller text (Shift+A)"
                data-testid="text-smaller"
                disabled={scale <= TEXT_STEPS[0]}
                onClick={() => setScale(stepTextScale(-1))}
              >
                A−
              </button>
              <button
                className="pm-step pm-steppct"
                title="Back to 100%"
                data-testid="text-size"
                onClick={() => setScale(applyTextScale(1))}
              >
                {pct(scale)}
              </button>
              <button
                className="pm-step"
                aria-label="Larger text"
                title="Larger text (Shift+E)"
                data-testid="text-larger"
                disabled={scale >= TEXT_STEPS[TEXT_STEPS.length - 1]}
                onClick={() => setScale(stepTextScale(1))}
              >
                A+
              </button>
            </span>
          </div>
          <div className="pm-sep" />
          <a className="pm-item" href="/assistant">
            <span>Assistant</span>
            <span className="pm-hint">what it did, and its rules</span>
          </a>
          <a className="pm-item" href="/connections">
            <span>Connections</span>
          </a>
          <a className="pm-item" href="/tuning">
            <span>What matters to me</span>
          </a>
          <a className="pm-item" href="/tuning#autoclear">
            <span>Inbox auto-clear</span>
            <span className="pm-hint">per source</span>
          </a>
          {(isOwner || isAdmin) && (
            <a className="pm-item" href="/admin">
              <span>Workspace</span>
              <span className="pm-hint">members, invites</span>
            </a>
          )}
                    <a className="pm-item" href="/api/export">
            <span>Download my data</span>
          </a>
          <div className="pm-sep" />
          <a className="pm-item" href="/api/auth/signout">
            <span>Sign out</span>
          </a>
        </div>
      )}
    </div>
  );
}
