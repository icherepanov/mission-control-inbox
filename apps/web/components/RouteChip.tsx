"use client";

import { useState } from "react";
import type { FeedCard } from "@/lib/types";
import { postPanel, useCardPanel } from "@/lib/use-card-panel";
import { api } from "@/lib/api-client";

/* ================= one-tap routing (triage cards) =================
 * The server proposes who/stage/priority/deadline/project/team with every
 * Linear id already resolved; one tap applies the whole proposal through
 * /api/linear/update and the card completes. */

interface RouteSuggestionWire {
  assignee: string;
  assigneeId: string;
  status: string;
  stateId: string | null;
  stateName: string;
  stateType: string | null;
  priority: string;
  priorityValue: number;
  dueDate: string | null;
  /** the model judged this more than a week of work — worth splitting first */
  oversized?: boolean;
  projectId: string | null;
  projectName: string | null;
  teamId: string | null;
  teamName: string | null;
  currentTeam: string;
  why: string;
}

function RouteChip({
  c,
  onToast,
  onRouted,
}: {
  c: FeedCard;
  onToast: (m: string) => void;
  onRouted: () => void;
}) {
  // undefined = thinking, null = no suggestion (chip disappears)
  const { data: s } = useCardPanel<RouteSuggestionWire>("route", c, async (signal) => {
    const j = await postPanel<{ suggestion?: RouteSuggestionWire }>(
      "/api/linear/route-suggest",
      { itemId: c.id },
      signal,
    );
    return j?.suggestion ?? null;
  });
  const [applying, setApplying] = useState(false);

  if (s === undefined) {
    return <div className="routechip routechip-thinking">Working out the best route…</div>;
  }
  if (!s) return null;

  const apply = async () => {
    setApplying(true);
    try {
      const body: Record<string, unknown> = {
        itemId: c.id,
        assigneeId: s.assigneeId,
        assigneeName: s.assignee,
        priority: s.priorityValue,
      };
      if (s.stateId) {
        body.stateId = s.stateId;
        body.stateName = s.stateName;
        if (s.stateType) body.stateType = s.stateType;
      }
      if (s.dueDate) body.dueDate = s.dueDate;
      if (s.projectId) {
        body.projectId = s.projectId;
        body.projectName = s.projectName;
      }
      if (s.teamId) {
        body.teamId = s.teamId;
        body.teamName = s.teamName;
      }
      const j = await api<{ dropped?: string[] }>("/api/linear/update", { body, fallback: "routing failed" });
      // a field the issue's team cannot hold is left behind rather than
      // failing the route — say which, so the chip is never a half-truth
      const skipped = j.dropped?.length ? ` (no ${j.dropped.join(", ")} — belongs to another team)` : "";
      onToast(
        `Routed to ${s.assignee} — ${s.stateName}, ${s.priority}` +
          (s.dueDate ? `, due ${s.dueDate}` : "") +
          (s.projectName && !j.dropped?.includes("project") ? ` · ${s.projectName}` : "") +
          skipped,
      );
      onRouted();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Routing failed");
      setApplying(false);
    }
  };

  return (
    <div className="routechip">
      <div className="routechip-main">
        <div className="flowlabel">Suggested route</div>
        <div className="routechip-line">
          <b>{s.assignee}</b> · {s.stateName} · {s.priority}
          {s.dueDate ? ` · due ${s.dueDate}` : ""}
          {s.projectName ? ` · ${s.projectName}` : ""}
          {" · "}
          {s.teamName ?? s.currentTeam}
        </div>
        {s.why && <div className="routechip-why">{s.why}</div>}
        {s.oversized && (
          <div className="routechip-split">
            Looks bigger than a week of work — worth splitting into week-sized tasks before it
            gets scheduled.
          </div>
        )}
      </div>
      <button className="primary routechip-btn" onClick={apply} disabled={applying}>
        {applying ? "Routing…" : "Route"}
      </button>
    </div>
  );
}


export default RouteChip;
