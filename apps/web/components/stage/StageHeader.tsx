"use client";

import type { FeedMeta } from "@/lib/types";
import { APP_VERSION } from "@/lib/version";
import NextMeeting from "../NextMeeting";
import ProfileMenu, { type Me } from "../ProfileMenu";
import SyncStatus from "./SyncStatus";

/** The header: next meeting, source health, Update, the sync chip and the
 * account menu. One inbox, no tabs: each card's source icon says where it is
 * from. */
export default function StageHeader({
  me,
  meta,
  syncing,
  onSync,
  themeMode,
  onCycleTheme,
  notifyLabel,
  onCycleNotify,
}: {
  me: Me;
  meta?: FeedMeta;
  syncing: boolean;
  onSync: () => void;
  themeMode: string;
  onCycleTheme: () => void;
  notifyLabel: string;
  onCycleNotify: () => void;
}) {
  const aiStatus = !meta
    ? ""
    : meta.pendingEnrichment > 0
      ? meta.aiAvailable
        ? `AI digest pending on ${meta.pendingEnrichment} items…`
        : `AI digest unavailable (${meta.pendingEnrichment} undigested)`
      : "";
  return (
    <header>
      <div className="hbar">
        <div className="hbar-side">
          <NextMeeting />
        </div>
        {/* the middle column of the bar, kept empty: it centres nothing now,
            but the right side's placement counts on it */}
        <div className="tabs" title={aiStatus || undefined} />
        <div className="hbar-side hbar-right">
          {/* a source whose last sweep FAILED. Persistent on purpose: without
              it, a dead key looks exactly like a quiet day. */}
          {meta?.sourceHealth && Object.keys(meta.sourceHealth).length > 0 && (
            <a
              className={
                "syncchip " +
                (Object.values(meta.sourceHealth).some((h) => h.error)
                  ? "syncchip-broken"
                  : "syncchip-warn")
              }
              href="/connections"
              title={Object.entries(meta.sourceHealth)
                .map(([s, h]) => `${s}: ${h.error ?? h.warning}`)
                .join("\n")}
            >
              ⚠ {Object.keys(meta.sourceHealth).join(", ")}
              {/* the phone keeps the warning, drops the words: the chip
                  links to Connections, which says the rest */}
              <span className="desktop-only">
                &nbsp;—{" "}
                {Object.values(meta.sourceHealth).some((h) => h.error && h.kind === "credential")
                  ? "reconnect"
                  : Object.values(meta.sourceHealth).some((h) => h.error)
                    ? "not answering"
                    : "see Connections"}
              </span>
            </a>
          )}
          {meta?.version && meta.version !== APP_VERSION && (
            <button
              className="syncchip syncchip-update"
              onClick={() => window.location.reload()}
              title={`Version ${meta.version} shipped — reload to get it (B)`}
            >
              ↻ Update <span className="kbd">B</span>
            </button>
          )}
          <SyncStatus lastSyncTs={meta?.lastSyncTs} syncing={syncing} onSync={onSync} />
          <ProfileMenu
            me={me}
            themeMode={themeMode}
            syncing={syncing}
            onSync={onSync}
            onCycleTheme={onCycleTheme}
            notifyLabel={notifyLabel}
            onCycleNotify={onCycleNotify}
            isOwner={!!meta?.isOwner}
            isAdmin={meta?.workspaceRole === "admin"}
          />
        </div>
      </div>
    </header>
  );
}
