"use client";

import { useEffect, useState } from "react";

/* Freshness in one glance: ✓ green when the last source sweep is recent,
 * amber with the age when it isn't, a spinner while one runs — and the
 * whole chip IS the sync button. */
export default function SyncStatus({
  lastSyncTs,
  syncing,
  onSync,
}: {
  lastSyncTs?: number;
  syncing: boolean;
  onSync: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  const age = lastSyncTs ? now - lastSyncTs : null;
  const mins = age !== null ? Math.max(0, Math.floor(age / 60_000)) : null;
  const fresh = mins !== null && mins < 7;
  // minutes, then hours, then days: "2880m ago" says nothing at a glance
  const ago = mins === null ? "" : mins < 60 ? `${mins}m` : mins < 48 * 60 ? `${Math.floor(mins / 60)}h` : `${Math.floor(mins / 1440)}d`;
  const label = syncing
    ? "syncing…"
    : mins === null
      ? "sync"
      : mins < 1
        ? "✓ up to date"
        : fresh
          ? `✓ ${ago} ago`
          : `${ago} ago — sync`;
  return (
    <button
      className={"syncchip" + (syncing ? " syncchip-busy" : fresh ? " syncchip-ok" : " syncchip-stale")}
      onClick={() => !syncing && onSync()}
      title={
        lastSyncTs
          ? `Sources last swept ${new Date(lastSyncTs).toLocaleTimeString()} — click to sync now`
          : "Click to sync all sources now"
      }
    >
      {syncing ? "⟳ " : ""}
      {label}
    </button>
  );
}
