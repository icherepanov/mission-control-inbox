"use client";

import { useEffect, useRef } from "react";
import type { FeedCard, FullContent } from "@/lib/types";
import { esc, factHtml, linkify } from "@/lib/textui";
import { issueStatusChip } from "@/lib/status-chip";
import { dueBadge } from "@/lib/due";
import SourceIcon from "./SourceIcon";
import CardFlow from "./card/CardFlow";
import { inHorizontalScroller } from "./card/helpers";
import { prefetchPanels } from "./card/panels";
import Timeline from "./card/Timeline";

const SOURCE_LABEL: Record<string, string> = { gmail: "Email", linear: "Linear", slack: "Slack" };
/** the Linear states worth a tag on the card: they change what you do */
const LOUD_STATES = new Set(["triage", "completed", "canceled"]);

/* ================= the big card ================= */

export default function Card(props: {
  card: FeedCard;
  waitMode: boolean;
  snoozeOptions: [string, string, number][];
  fullContent?: FullContent;
  onDone: () => void;
  onWait: () => void;
  /** X: "no" — opens the reason picker above the card */
  onNo: () => void;
  /** the one primary button: "Done" on your own, "Clear it" / "Do it: …" on a plan */
  primaryLabel?: string;
  /** "Not mine" on your own, "No" on a plan */
  noLabel?: string;
  /** the primary's label on the narrowest phones (doItShort) */
  primaryShort?: string;
  onSnooze: (wake: number) => void;
  onNeedFull: () => void;
  onTriageSaved: () => void;
  onToast: (m: string) => void;
  /** a link on the card opened the source (it opens itself; this records it) */
  onVisitSource?: () => void;
  onSwipe: (dir: "left" | "right") => void;
  /** the plan line, the first thing in the action row (Inbox ProposalBar) */
  plan?: React.ReactNode;
}) {
  const {
    card: c,
    waitMode,
    snoozeOptions,
  } = props;
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  // the issue's CURRENT state, only when it changes your move: still in
  // triage, or already closed (refreshed by every sweep). "Todo" or "In
  // Progress" on every task card would be one more tag to read past.
  const st = c.source === "linear" && LOUD_STATES.has(String(c.sourceMeta.statusType ?? "")) ? issueStatusChip(c.sourceMeta) : null;
  const due = c.source === "linear" ? dueBadge(c.sourceMeta.dueDate, c.sourceMeta.statusType) : null;
  useEffect(prefetchPanels, []);

  return (
    <>
      <div
        className={"bigcard " + c.band}
        key={c.id}
        onTouchStart={(e) => {
          touchStart.current = inHorizontalScroller(e.target, e.currentTarget)
            ? null
            : { x: e.touches[0].clientX, y: e.touches[0].clientY };
        }}
        onTouchEnd={(e) => {
          const s = touchStart.current;
          touchStart.current = null;
          if (!s) return;
          const dx = e.changedTouches[0].clientX - s.x;
          const dy = e.changedTouches[0].clientY - s.y;
          if (Math.abs(dx) > 70 && Math.abs(dy) < 50) props.onSwipe(dx > 0 ? "right" : "left");
        }}
      >
        <div className="chead">
          {/* A task's deadline is the first thing on its card: in the grey
              timeline under the facts it is too easy to miss. */}
          {due && (
            <div className={"duebar " + due.tone} data-testid="card-due">
              <b>{due.when}</b>
              <span className="duedate">{due.date}</span>
            </div>
          )}
          <div className="meta">
            {/* the mark alone: "Open in Slack" under the headline says it in words */}
            <span className={"src " + c.source} role="img" aria-label={SOURCE_LABEL[c.source] ?? c.source} title={SOURCE_LABEL[c.source] ?? c.source}>
              <SourceIcon source={c.source} size={14} />
            </span>
            <span className="who">{c.fromName}</span>
            {/* who they are FROM: a first name alone says nothing about which
                company is asking */}
            {c.fromOrg && <span className="fromorg">· {c.fromOrg}</span>}
            {c.channel && <span>· {c.channel}</span>}
            {st && (
              <span className={"stchip " + st.cls} title="The issue's current status in Linear">
                {st.label}
              </span>
            )}
          </div>
          {/* the line (what to do, or what happened), then the few facts that
              decide it. A brief with no facts shows its prose context
              instead. */}
          <div className={"headline" + (c.digest ? "" : " pend")}>
            {c.digest?.line ?? c.digest?.gist ?? c.title}
          </div>
          {c.digest?.facts ? (
            c.digest.facts.length > 0 && (
              <ul className="facts" data-testid="card-facts">
                {c.digest.facts.map((f) => (
                  <li key={f} dangerouslySetInnerHTML={{ __html: factHtml(f) }} />
                ))}
              </ul>
            )
          ) : (
            c.digest?.context?.trim() && (
              <p
                className="brief headbrief"
                dangerouslySetInnerHTML={{ __html: linkify(esc(c.digest.context.trim())) }}
              />
            )
          )}
          {/* why a Linear notification surfaced ("@mention by …") is not
              shown: the sender is in the line above and the brief says what */}
          <Timeline c={c} onVisit={props.onVisitSource} />
        </div>
        <div className="pbody">
          <CardFlow
            key={c.id}
            c={c}
            fullContent={props.fullContent}
            onNeedFull={props.onNeedFull}
            onTriageSaved={props.onTriageSaved}
            onToast={props.onToast}
          />
        </div>
        {/* The ONE place a decision is made: the plan's one line, then
            the primary does what the plan says (or closes your own), No
            asks why, Later parks it. */}
        <div className="cfoot" data-testid="card-actions">
          {props.plan}
          <button className="primary" onClick={props.onDone} data-testid="do-it">
            <span className="lbl-full">{props.primaryLabel ?? "Done"}</span>
            <span className="lbl-short">{props.primaryShort ?? props.primaryLabel ?? "Done"}</span>{" "}
            <span className="kbd">D</span>
          </button>
          <button onClick={props.onNo} data-testid="say-no">
            <span className="lbl-full">{props.noLabel ?? "No"}</span>
            <span className="lbl-short">No</span> <span className="kbd">X</span>
          </button>
          <button onClick={props.onWait}>
            Later <span className="kbd">W</span>
          </button>
          {/* Three decisions, nothing else. Opening the source is the link
              under the headline, and its key is in the footer. */}
        </div>
        {waitMode && (
          <div className="waitmenu">
            Wake:
            {snoozeOptions.map(([k, l, t]) => (
              <button key={k} className="small" onClick={() => props.onSnooze(t)}>
                <b>{k}</b>
                {l}
              </button>
            ))}
            <span className="spacer"></span>
            <span style={{ fontSize: "0.7812rem" }}>Esc to cancel</span>
          </div>
        )}
      </div>
    </>
  );
}
