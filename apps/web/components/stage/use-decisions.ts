"use client";

import { useCallback, useRef, type Dispatch, type SetStateAction } from "react";
import type { FeedCard } from "@/lib/types";
import { hhmm } from "@/lib/textui";
import type { useFeed } from "@/hooks/use-feed";
import type { useToast } from "@/hooks/use-toast";
import { track } from "@/lib/track";

type Feed = ReturnType<typeof useFeed>;

/** The decisions on a card (done, not relevant, wait, undo): the post that
 * records each one, and the local change that takes the card off the list. */
export function useDecisions({
  openInbox,
  patchCard,
  mutate,
  refetch,
  toast,
  setSelId,
  setWaitMode,
}: {
  openInbox: FeedCard[];
  patchCard: Feed["patchCard"];
  mutate: Feed["mutate"];
  refetch: Feed["refetch"];
  toast: ReturnType<typeof useToast>["toast"];
  setSelId: Dispatch<SetStateAction<string | null>>;
  setWaitMode: Dispatch<SetStateAction<boolean>>;
}) {
  const lastAction = useRef<{
    type: string;
    id: string;
    card: FeedCard;
    muteKey?: string;
    wake?: number;
  } | null>(null);

  /** Result of a decision post. `ok` is ALWAYS set: with an empty object
   * `r.ok !== false` would read a failed post as a success. */
  const postDecision = useCallback(
    async (
      itemId: string,
      action: string,
      decisionMeta: Record<string, unknown> = {},
    ): Promise<{ ok: boolean; muteCount?: number }> => {
      try {
        const res = await fetch("/api/decisions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ itemId, action, meta: decisionMeta }),
        });
        if (!res.ok) {
          // the card is already gone from the user's screen, but the server
          // never recorded it — say so instead of leaving a silent "Done"
          const detail = await res
            .json()
            .then((j: { error?: string }) => j.error)
            .catch(() => null);
          console.warn("[decisions] rejected:", res.status, detail);
          toast(
            res.status === 401
              ? "Signed out — sign in again to save that"
              : `Couldn't save that (${res.status}) — it may come back`,
          );
          return { ok: false };
        }
        const json = (await res.json()) as { ok?: boolean; muteCount?: number };
        return { ok: json.ok !== false, muteCount: json.muteCount };
      } catch {
        toast("Sync failed — decision kept locally");
        return { ok: false };
      }
    },
    [toast],
  );

  const advanceAfter = useCallback(
    (cId: string) => {
      const f = openInbox;
      const i = f.findIndex((x) => x.id === cId);
      return (f[i + 1] ?? f[i - 1] ?? f[0])?.id ?? null;
    },
    [openInbox],
  );

  /* ---------- decisions ---------- */
  /** The scaffold every decision shares: advance the selection, patch the
   * card optimistically, snapshot for undo, close the wait menu. */
  const dismissCard = useCallback(
    (
      c: FeedCard,
      snapshot: NonNullable<typeof lastAction.current>,
      patch: Partial<FeedCard>,
    ) => {
      const nx = advanceAfter(c.id);
      patchCard(c.id, patch);
      lastAction.current = snapshot;
      setSelId(nx === c.id ? null : nx);
      setWaitMode(false);
    },
    [advanceAfter, patchCard, setSelId, setWaitMode],
  );

  /* No toast: the card leaving the list is the confirmation, and a "Done"
   * on every D would be noise. Failures still toast (postDecision), and Z
   * undoes. */
  const markDone = useCallback(
    (c: FeedCard, _opts?: { quiet?: boolean }) => {
      dismissCard(c, { type: "done", id: c.id, card: c }, { state: "done", snoozedUntil: null });
      void postDecision(c.id, "done");
      track("card.done", { source: c.source, band: c.band, kind: c.kind });
    },
    [dismissCard, postDecision],
  );

  const markIrrelevant = useCallback(
    (c: FeedCard) => {
      dismissCard(c, { type: "irrelevant", id: c.id, card: c, muteKey: c.muteKey }, { state: "done" });
      track("card.irrelevant", { source: c.source, band: c.band });
      void postDecision(c.id, "irrelevant", { muteKey: c.muteKey, band: c.band, score: c.score }).then((r) => {
        // postDecision already toasted the failure; a success toast here would
        // clear it one microtask later and the user would never see it
        // only the mute is news: one mark alone changes nothing on screen
        if (!r.ok || (r.muteCount ?? 1) < 2) return;
        toast(`Muted "${c.fromName}": the next ones skip your list`);
        void refetch();
      });
    },
    [dismissCard, postDecision, refetch, toast],
  );

  const snooze = useCallback(
    (c: FeedCard, wake: number) => {
      dismissCard(
        c,
        { type: "snooze", id: c.id, card: c, wake },
        { snoozedUntil: wake, wokeFromWaiting: false },
      );
      void postDecision(c.id, "wait", { wakeAt: wake });
      toast("Waiting until " + hhmm(wake));
    },
    [dismissCard, postDecision, toast],
  );

  /** Z after an accepted plan. A plain close can be taken back; a plan that
   * changed the source (a routed ticket) cannot, so Z then says there is
   * nothing to undo instead of bringing back some older card. */
  const rememberForUndo = useCallback((c: FeedCard | null) => {
    lastAction.current = c ? { type: "done", id: c.id, card: c } : null;
  }, []);

  /** Bring back the exact card the last decision dismissed, put it on screen,
   * and select it. A refetch may have dropped the now-"done" item from the
   * local list, so restore from the snapshot rather than assuming it's still
   * there. */
  const undoLast = useCallback(() => {
    const la = lastAction.current;
    if (!la) return toast("Nothing to undo");
    const restore: Partial<FeedCard> = {
      state: "open",
      fresh: true,
      snoozedUntil: null,
      wokeFromWaiting: false,
    };
    mutate((d) => {
      const present = d.cards.some((x) => x.id === la.id);
      const cards = present
        ? d.cards.map((x) => (x.id === la.id ? { ...x, ...restore } : x))
        : [{ ...la.card, ...restore }, ...d.cards];
      return { ...d, cards };
    });
    const undoAction =
      la.type === "irrelevant" ? "irrelevant" : la.type === "snooze" ? "wait" : "done";
    void postDecision(la.id, "undo", { undoAction, muteKey: la.muteKey });
    setWaitMode(false);
    setSelId(la.id);
    lastAction.current = null;
    toast(`Restored — ${la.card.fromName}`);
  }, [mutate, postDecision, toast, setWaitMode, setSelId]);

  return { postDecision, advanceAfter, markDone, markIrrelevant, snooze, rememberForUndo, undoLast };
}
