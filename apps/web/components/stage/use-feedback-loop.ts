"use client";

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { POSTPONE_REASON } from "@mission-control/core";
import type { FeedCard, FeedMeta } from "@/lib/types";
import { api } from "@/lib/api-client";
import { drain } from "@/lib/drain";
import type { InboxSection, InboxView } from "@/lib/inbox-view";
import type { useToast } from "@/hooks/use-toast";
import type { useFeed } from "@/hooks/use-feed";
import { track } from "@/lib/track";
import type { useDecisions } from "./use-decisions";

type Feed = ReturnType<typeof useFeed>;
type Decisions = ReturnType<typeof useDecisions>;

/** The verdicts on the plans (D, Shift+D, X and why), parking a card (W)
 * and walking the list (A/E). */
export function useFeedbackLoop({
  current,
  openInbox,
  inboxBy,
  effSelId,
  meta,
  bucketOf,
  postDecision,
  advanceAfter,
  markDone,
  markIrrelevant,
  snooze,
  rememberForUndo,
  patchCard,
  patchCards,
  toast,
  setSelId,
  setWaitMode,
  setRejecting,
  setNeedsMe,
}: {
  current: FeedCard | null;
  openInbox: FeedCard[];
  inboxBy: InboxView;
  effSelId: string | null;
  meta: FeedMeta | undefined;
  bucketOf: (c: FeedCard) => InboxSection;
  postDecision: Decisions["postDecision"];
  advanceAfter: Decisions["advanceAfter"];
  markDone: Decisions["markDone"];
  markIrrelevant: Decisions["markIrrelevant"];
  snooze: Decisions["snooze"];
  rememberForUndo: Decisions["rememberForUndo"];
  patchCard: Feed["patchCard"];
  patchCards: Feed["patchCards"];
  toast: ReturnType<typeof useToast>["toast"];
  setSelId: Dispatch<SetStateAction<string | null>>;
  setWaitMode: Dispatch<SetStateAction<boolean>>;
  setRejecting: Dispatch<SetStateAction<boolean>>;
  setNeedsMe: Dispatch<SetStateAction<ReadonlySet<string>>>;
}) {
  /** plan cards opened in their source (G or the card's link): coming back,
   * D means "I handled it there", not "carry out the plan" */
  const [visited, setVisited] = useState<ReadonlySet<string>>(new Set());
  /** when the current card was put on screen, for the review's dwell */
  const shownAt = useRef<{ id: string; at: number } | null>(null);

  /* ---------- the feedback loop ----------
   * Every verdict on a proposal is a labelled example: accept (it was right),
   * edit (right idea, different details), reject (wrong, and why). The server
   * recomputes the proposal and, on accept, carries it out. */
  useEffect(() => {
    if (current && shownAt.current?.id !== current.id) shownAt.current = { id: current.id, at: Date.now() };
  }, [current]);
  const postReview = useCallback(
    async (
      c: FeedCard,
      verdict: "accept" | "reject",
      reason?: string,
      opts: { self?: boolean } = {},
    ) => {
      const dwellMs = shownAt.current?.id === c.id ? Date.now() - shownAt.current.at : null;
      // the plan as it was shown: the lesson is about what was on the card
      const shown = c.proposal ? { rule: c.proposal.rule, action: c.proposal.action, title: c.proposal.title } : null;
      return api<{ ok: boolean; did: string | null }>("/api/assist/review", {
        body: { itemId: c.id, verdict, reason: reason ?? null, dwellMs, shown, ...(opts.self ? { self: true } : {}) },
        fallback: "Could not record that",
      });
    },
    [],
  );
  /** Open the card in its source. On a plan card that marks it: the person is
   * going to handle it there, so D will close it without running the plan. */
  const visitSource = useCallback(
    (c: FeedCard, open = true) => {
      setVisited((v) => (v.has(c.id) ? v : new Set(v).add(c.id)));
      void postDecision(c.id, "open", {});
      if (open) window.open(c.url, "_blank");
    },
    [postDecision],
  );
  const acceptProposal = useCallback(
    async (c: FeedCard) => {
      if (!c.proposal || c.proposal.bucket !== "approve") return;
      setRejecting(false);
      const nx = advanceAfter(c.id);
      patchCard(c.id, { state: "done" });
      setSelId(nx === c.id ? null : nx);
      try {
        const self = visited.has(c.id);
        const r = await postReview(c, "accept", undefined, { self });
        rememberForUndo(r.did && !/^(cleared|closed)$/.test(r.did) ? null : c);
        // say what it did in Linear ("Routed to …"); a plain close
        // needs no words, the row leaving the list says it
        if (r.did && !/^(cleared|closed)$/.test(r.did)) toast(`${r.did[0].toUpperCase()}${r.did.slice(1)}`);
      } catch (e) {
        patchCard(c.id, { state: "open" });
        toast(e instanceof Error ? e.message : "Could not do that");
      }
    },
    [patchCard, postReview, toast, advanceAfter, visited, rememberForUndo, setRejecting, setSelId],
  );
  /** D: do what the card says. On a plan, the assistant carries it out; on
   * your own card, it is done (and the bucket was right). */
  const doIt = useCallback(
    (c: FeedCard) => {
      if (c.proposal && bucketOf(c) === "approve") {
        void acceptProposal(c);
        return;
      }
      if (c.proposal) void postReview(c, "accept").catch(() => {});
      markDone(c);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bucketOf, acceptProposal, postReview],
  );
  /** Shift+D: every plan in I'll handle, a few at a time (each one writes to
   * its source), then one summary. Each counts as a "yes" to that rule. */
  const doAll = useCallback(() => {
    const batch = inboxBy.approve.filter((c) => c.proposal);
    if (!batch.length) return;
    patchCards(batch.map((c) => c.id), { state: "done" });
    setRejecting(false);
    toast(`Doing ${batch.length}…`);
    void drain(batch, (c) => postReview(c, "accept", undefined, { self: visited.has(c.id) }).then(() => true, () => false)).then((failed) => {
      patchCards(failed.map((c) => c.id), { state: "open" });
      toast(
        failed.length
          ? `Done ${batch.length - failed.length}, ${failed.length} could not be done and are back`
          : `Done all ${batch.length}`,
      );
    });
  }, [inboxBy, patchCards, postReview, toast, visited, setRejecting]);

  const moveSel = useCallback(
    (d: number) => {
      // A/E walk the list of the inbox tab that is open
      const f = openInbox;
      if (!f.length) return;
      let i = f.findIndex((c) => c.id === effSelId);
      i = Math.min(Math.max(i + d, 0), f.length - 1);
      setSelId(f[i].id);
      setWaitMode(false);
      setRejecting(false);
    },
    [openInbox, effSelId, setSelId, setWaitMode, setRejecting],
  );

  const snoozeOptions = useCallback((): [string, string, number][] => {
    const o: [string, string, number][] = [
      ["1", "1 hour", Date.now() + 36e5],
      ["2", "3 hours", Date.now() + 3 * 36e5],
    ];
    const eve = new Date();
    eve.setHours(18, 0, 0, 0);
    o.push(["3", "Evening", eve.getTime() > Date.now() ? eve.getTime() : Date.now() + 2 * 36e5]);
    const tom = new Date();
    tom.setDate(tom.getDate() + 1);
    tom.setHours(meta?.snoozeHour ?? 9, 0, 0, 0);
    o.push(["4", "Tomorrow", tom.getTime()]);
    return o;
  }, [meta]);

  /** Wait means "tomorrow" outright: the common case, no menu. */
  const waitTomorrow = useCallback(
    (c: FeedCard) => {
      const tom = new Date();
      tom.setDate(tom.getDate() + 1);
      tom.setHours(meta?.snoozeHour ?? 9, 0, 0, 0);
      snooze(c, tom.getTime());
      track("card.wait", { source: c.source, band: c.band });
    },
    [meta, snooze],
  );

  const rejectWith = useCallback(
    (c: FeedCard, reason: string) => {
      setRejecting(false);
      void postReview(c, "reject", reason).catch(() => toast("Could not record that"));
      switch (reason) {
        case "Wrong owner":
        case "Wrong priority":
          // the rule learns from the reason; the ticket itself is fixed in
          // Linear
          toast("Noted. To fix it now, open it in Linear (G).");
          return;
        case "Needs me":
          setNeedsMe((prev) => new Set(prev).add(c.id));
          toast("Moved to Needs you");
          return;
        case POSTPONE_REASON:
          // parked like W; the review it posted is not a vote (reviewStats)
          waitTomorrow(c);
          return;
        case "Not relevant":
          markIrrelevant(c);
          return;
        default:
          // "No reply needed", "Someone else's": handled, and the bucket was wrong
          markDone(c);
      }
    },
    [postReview, toast, waitTomorrow, markIrrelevant, markDone, setRejecting, setNeedsMe],
  );

  return { visited, visitSource, doIt, doAll, moveSel, snoozeOptions, waitTomorrow, rejectWith };
}
