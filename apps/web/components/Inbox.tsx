"use client";

import { useEffect, useRef } from "react";
import { POSTPONE_REASON, type Proposal } from "@mission-control/core";
import SourceIcon from "./SourceIcon";
import { isUnseen } from "@/lib/attention";
import { dueBadge } from "@/lib/due";
import { age } from "@/lib/textui";
import type { FeedCard } from "@/lib/types";

/* ============================================================
 * The assistant inbox: the one screen, one list.
 *
 *   Needs you     only what you must do yourself: answer a person,
 *                 make a call. The draft and the context wait in the card.
 *   I'll handle   the assistant has a plan (clear, route, backlog). D does
 *                 it, X says why not; every answer teaches the rule.
 *   Closed today  folded at the bottom (3 opens it), each with Undo.
 *
 * One list rather than tabs: tabs would hide half the work behind a number,
 * and the same key would mean different things on each. Left: the list.
 * Right (rendered by Stage): the plan on top, the card under it, and one
 * action row at the bottom of the card.
 * ============================================================ */

/** a closed row says who closed it: the assistant by itself, you, or the source */
export function closedChip(c: FeedCard): { text: string; tone: "go" | "me" | "" } {
  if (c.closedBy === "assistant") return { text: "I did it", tone: "go" };
  if (c.closedBy === "source") return { text: `In ${c.source === "gmail" ? "Gmail" : c.source === "slack" ? "Slack" : "Linear"}`, tone: "" };
  return { text: "You", tone: "" };
}

/** A plan row's chip, only when the plan is more than closing it: the
 * section already says "I'll handle", and a tag on every row (Reply, Decide,
 * Your ticket, Close) would make the list loud. A route or a Backlog move
 * keeps its chip, so Do all shows where things go. */
export function planChip(p: Proposal | undefined): { text: string; tone: "go" | "me" | "" } {
  const k = p?.action.kind;
  return k === "route" || k === "backlog" || k === "cancel" ? actionChip(p) : { text: "", tone: "" };
}

/** what the plan does, in a few words (the button's label is built from it) */
export function actionChip(p: Proposal | undefined): { text: string; tone: "go" | "me" | "" } {
  if (!p) return { text: "", tone: "" };
  const a = p.action;
  switch (a.kind) {
    case "reply":
      return { text: "Reply", tone: "me" };
    case "decide":
      return { text: p.rule === "assigned-to-you" ? "Your ticket" : "Decide", tone: "me" };
    case "clear":
      return { text: "Close", tone: "go" };
    case "backlog":
      return { text: "→ Backlog", tone: "go" };
    case "cancel":
      return { text: "→ Cancel", tone: "go" };
    case "route": {
      const who = a.assignee ? a.assignee.split("@")[0].split(/\s+/)[0] : "";
      return { text: `→ ${who.charAt(0).toUpperCase() + who.slice(1)}${a.state ? " · " + a.state : ""}`, tone: "go" };
    }
  }
}

/** The label of the one primary button, for the card's action row. */
export function doItLabel(p: Proposal | undefined, mine: boolean): string {
  if (mine || !p) return "Done";
  switch (p.action.kind) {
    case "clear":
      return "Close it";
    case "route":
    case "backlog":
    case "cancel":
      return `Do it: ${actionChip(p).text.slice(2)}`; // the chip minus its "→ "
    default:
      return "Done";
  }
}

/** The same button on the narrowest phones (360px): the plan bar above
 * already says it in full, so the button keeps only the part that differs. */
export function doItShort(p: Proposal | undefined, mine: boolean): string {
  if (mine || !p) return "Done";
  const a = p.action;
  if (a.kind === "clear") return "Close it";
  if (a.kind === "route") return a.assignee ? `→ ${actionChip(p).text.slice(2).split(" · ")[0]}` : "Route";
  return actionChip(p).text;
}

export function reasonsFor(mine: boolean): string[] {
  return REJECT_REASONS[mine ? "me" : "approve"];
}

/** "Sam Porter" + "Sam sent the draft…" reads "Sam Porter sent the draft…":
 * the brief's line usually opens with the sender, who is already in bold. */
export function dropLeadingName(line: string, from?: string | null): string {
  const name = (from ?? "").trim();
  if (!name) return line;
  for (const lead of [name, name.split(/\s+/)[0]!]) {
    if (lead && line.toLowerCase().startsWith(lead.toLowerCase() + " ")) return line.slice(lead.length + 1);
  }
  return line;
}

/** What the row says the card is about; the chip next to it says the plan. */
export function rowLine(c: FeedCard): string {
  return dropLeadingName(c.digest?.line ?? c.digest?.gist ?? c.proposal?.title ?? c.title, c.fromName);
}

function Row({
  c,
  cur,
  chip,
  onSelect,
  recedes = false,
}: {
  c: FeedCard;
  cur: boolean;
  chip: { text: string; tone: string };
  onSelect: (id: string) => void;
  /** a plan already seen steps back, so the new ones stand out; what needs
   * you never does */
  recedes?: boolean;
}) {
  // the deadline leads the row, as it leads the card; a card
  // closed here today is history, so Closed today shows none
  const open = c.state === "open";
  const due = c.source === "linear" && open ? dueBadge(c.sourceMeta.dueDate, c.sourceMeta.statusType) : null;
  // something happened on it since the last look
  const unseen = open && isUnseen(c);
  const seenPlan = recedes && open && c.seenTs !== undefined && !unseen;
  return (
    <div
      data-key={c.id}
      data-testid="inbox-row"
      className={"ib-row" + (cur ? " cur" : "") + (seenPlan ? " recede" : "")}
      onClick={() => onSelect(c.id)}
    >
      <SourceIcon source={c.source} size={16} className="ib-src" />
      <span className="ib-text">
        {due && (
          <span className={"ib-due " + due.tone} data-testid="row-due" title={due.date}>
            {due.when}
          </span>
        )}
        <b className="ib-who">{c.fromName || "Someone"}</b>{" "}
        <span className="ib-line">{rowLine(c)}</span>
        {chip.text && <span className={"ib-chip " + chip.tone}>{chip.text}</span>}
      </span>
      <span className="ib-age">
        {unseen && <i className="ib-new" data-testid="row-new" title="New since you last looked" aria-label="New" />}
        {age(c.ts)}
      </span>
    </div>
  );
}

export default function InboxList({
  me,
  approve,
  handled,
  showHandled,
  selId,
  onSelect,
  onDoAll,
  onToggleHandled,
  activity,
}: {
  /** "Today I handled 21 for you · yesterday 41": what it did by itself */
  activity?: string;
  me: FeedCard[];
  approve: FeedCard[];
  handled: FeedCard[];
  showHandled: boolean;
  selId: string | null;
  onSelect: (id: string) => void;
  /** take every plan in "I'll handle" (Shift+D) */
  onDoAll: () => void;
  onToggleHandled: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selId) return;
    root.current?.querySelector(`[data-key="${CSS.escape(selId)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selId]);

  return (
    <div className="ib-list" ref={root} data-testid="inbox">
      {activity && (
        <a className="ib-activity" href="/assistant" data-testid="inbox-activity" title="See what I did, and tell me where I was wrong">
          {activity} ›
        </a>
      )}
      <div className="ib-sec ib-sticky" data-testid="inbox-sec-me">
        <div className="ib-sechead">
          <span className="ib-sectitle">Needs you {me.length > 0 && <b>{me.length}</b>}</span>
        </div>
      </div>
      {me.length === 0 && (
        <div className="ib-empty" data-testid={approve.length ? undefined : "inbox-empty"}>
          Nothing needs you right now.
        </div>
      )}
      {me.map((c) => (
        <Row key={c.id} c={c} cur={c.id === selId} chip={{ text: "", tone: "" }} onSelect={onSelect} />
      ))}

      <div className="ib-sec ib-sticky" data-testid="inbox-sec-approve">
        <div className="ib-sechead">
          <span className="ib-sectitle">I&apos;ll handle {approve.length > 0 && <b>{approve.length}</b>}</span>
          {approve.length > 0 && (
            <button className="small" data-testid="do-all" onClick={onDoAll} title="Carry out every plan in this list (Shift+D)">
              Do all {approve.length} <span className="kbd">⇧D</span>
            </button>
          )}
        </div>
      </div>
      {approve.length === 0 && <div className="ib-empty">Nothing waiting on your OK.</div>}
      {approve.map((c) => (
        <Row key={c.id} c={c} cur={c.id === selId} chip={planChip(c.proposal)} onSelect={onSelect} recedes />
      ))}

      <button className="ib-sec ib-closed" data-testid="inbox-sec-handled" onClick={onToggleHandled} aria-expanded={showHandled}>
        <span className="ib-sectitle">
          {showHandled ? "▾" : "▸"} Closed today {handled.length > 0 && <b>{handled.length}</b>}
        </span>
      </button>
      {showHandled &&
        (handled.length === 0 ? (
          <div className="ib-empty">Nothing closed yet today.</div>
        ) : (
          handled.map((c) => <Row key={c.id} c={c} cur={c.id === selId} chip={closedChip(c)} onSelect={onSelect} />)
        ))}
    </div>
  );
}

/* ---------- the plan, one line in the card's action row ---------- */

export const REJECT_REASONS: Record<"approve" | "me", string[]> = {
  approve: ["Wrong owner", "Wrong priority", "Needs me", POSTPONE_REASON, "Not relevant"],
  me: ["No reply needed", "Someone else's", POSTPONE_REASON, "Not relevant"],
};

export function ProposalBar({
  card,
  mine,
  rejecting,
  handledThere = false,
  onReason,
  onCancelReject,
}: {
  card: FeedCard;
  /** in Needs you: yours to do, whatever the rule said */
  mine: boolean;
  rejecting: boolean;
  /** this plan's card was opened in its source: the next D means "handled it
   * there", so say so */
  handledThere?: boolean;
  onReason: (reason: string) => void;
  onCancelReject: () => void;
}) {
  const p = card.proposal;
  if (!p) return null;
  // your own card needs no explaining ("Your own ticket, assigned to you"):
  // the line shows only while No's reasons are open
  if (mine && !rejecting) return null;
  const reasons = reasonsFor(mine);
  /* One line over the buttons it explains: the button names the plan, this
   * says why. How often the rule was agreed with is on the Assistant page,
   * not on every card. No's reasons open here, right above No. */
  return (
    <div className="ib-prop" data-testid="proposal">
      {!mine && <span className="ib-pwhy">{p.why}</span>}
      {handledThere && (
        <span className="ib-conf" data-testid="proposal-handled-there">
          {" "}Handled it there? <span className="kbd">D</span> closes it here and changes nothing.
        </span>
      )}
      {rejecting && (
        <div className="ib-reasons" data-testid="proposal-reasons">
          <span className="ib-rq">Why not?</span>
          {reasons.map((r, i) => (
            <button key={r} className="ib-reason" onClick={() => onReason(r)}>
              <span className="kbd">{i + 1}</span> {r}
            </button>
          ))}
          <button className="ghost small" onClick={onCancelReject}>
            Esc
          </button>
        </div>
      )}
    </div>
  );
}
