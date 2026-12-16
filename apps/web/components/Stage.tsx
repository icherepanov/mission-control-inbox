"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FeedCard } from "@/lib/types";
import Card from "./Card";
import InboxList, { doItLabel, doItShort, ProposalBar } from "./Inbox";
import type { Me } from "./ProfileMenu";
import { inboxView, sectionOf } from "@/lib/inbox-view";
import { activityLine, activitySentence } from "@/lib/activity-text";
import { useFeed } from "@/hooks/use-feed";
import { useAttention, useLooking } from "@/hooks/use-attention";
import { isUnseen, NOTIFY_LABEL, newestUnseen } from "@/lib/attention";
import { useTheme } from "@/hooks/use-theme";
import { useToast } from "@/hooks/use-toast";
import HandledPane from "./stage/HandledPane";
import KeysSheet from "./stage/KeysSheet";
import StageFooter from "./stage/StageFooter";
import StageHeader from "./stage/StageHeader";
import { useDecisions } from "./stage/use-decisions";
import { useFeedbackLoop } from "./stage/use-feedback-loop";
import { useFullContent } from "./stage/use-full-content";
import { useFocusSelfHeal, useStageKeys } from "./stage/use-stage-keys";

/** how long a card stays on screen before it counts as seen: walking past
 * it with A/E is not reading it */
const SEEN_AFTER_MS = 1000;

export default function Stage({ me }: { me: Me }) {
  /* ---------- the assistant inbox ---------- */
  /** "Closed today" unfolded at the bottom of the list (3) */
  const [showHandled, setShowHandled] = useState(false);
  /** ? : every key, on one sheet */
  const [keysOpen, setKeysOpen] = useState(false);
  /** phone: a card is open full screen over the list (desktop shows both
   * side by side and ignores this) */
  const [detail, setDetail] = useState(false);
  const pushedDetail = useRef(false);
  const listScroll = useRef(0);
  /** X pressed: the reason picker is open for the current card */
  const [rejecting, setRejecting] = useState(false);
  /** cards answered "needs me": they move to Needs you until the rule learns */
  const [needsMe, setNeedsMe] = useState<ReadonlySet<string>>(new Set());
  const [selId, setSelId] = useState<string | null>(null);
  const [waitMode, setWaitMode] = useState(false);

  const { toastMsg, toastAction, toast } = useToast();
  const { themeMode, cycleTheme } = useTheme(toast);
  const { data, cards, meta, loadError, syncing, refetch, syncNow, mutate, patchCard, patchCards, markSeen } = useFeed(toast);

  /* ---------- what the inbox shows (lib/inbox-view.ts) ---------- */
  const view = useMemo(() => inboxView(cards, needsMe), [cards, needsMe]);
  const inboxBy = view;
  const openInbox = view.open;
  const bucketOf = useCallback((c: FeedCard) => sectionOf(c, needsMe), [needsMe]);

  const { postDecision, advanceAfter, markDone, markIrrelevant, snooze, rememberForUndo, undoLast } = useDecisions({
    openInbox,
    patchCard,
    mutate,
    refetch,
    toast,
    setSelId,
    setWaitMode,
  });

  const { fullContent, loadFull } = useFullContent();


  /* Learning is passive: every decision and edit is captured (decisions +
   * usage_events) and folded in by the nightly pass. */

  /* ---------- selection ---------- */
  // a Closed-today row in the pane: there is no current open card, so no key,
  // effect or timer can act on one behind it
  const selHandled = showHandled ? inboxBy.handled.find((c) => c.id === selId) ?? null : null;
  const validSel = openInbox.find((c) => c.id === selId);
  const effSelId = validSel ? selId : openInbox[0]?.id ?? null;
  const current = selHandled ? null : validSel ?? openInbox[0] ?? null;
  // nothing left to show: the phone falls back to the list on its own
  const showDetail = detail && (!!current || !!selHandled);

  /* The next Linear ticket's description and discussion load while this card
   * is being read, so stepping to it shows them at once instead of after a
   * live Linear round trip. Only issue cards fetch up front (see Card). */
  const nextCard = current ? openInbox[openInbox.findIndex((c) => c.id === current.id) + 1] : undefined;
  const prefetchId = nextCard && nextCard.source === "linear" && nextCard.sourceMeta?.key ? nextCard.id : null;
  useEffect(() => {
    if (!prefetchId) return;
    const c = openInbox.find((x) => x.id === prefetchId);
    const t = setTimeout(() => c && loadFull(c), 400);
    return () => clearTimeout(t);
    // the id is the trigger; loadFull and the list change identity on every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefetchId]);

  /* ---------- phone: list -> card -> back ----------
   * A row opens its card full screen; the browser's (and Android's) Back
   * returns to the list where it was. Only on a narrow screen does opening
   * a card push a history entry, so desktop history stays clean. */
  const narrow = () => typeof window !== "undefined" && window.matchMedia("(max-width: 860px)").matches;
  const openCard = useCallback((id: string) => {
    setSelId(id);
    setRejecting(false);
    if (!narrow()) return;
    listScroll.current = document.querySelector(".ib-list")?.scrollTop ?? 0;
    setDetail(true);
    if (!pushedDetail.current) {
      history.pushState({ mcDetail: 1 }, "");
      pushedDetail.current = true;
    }
    requestAnimationFrame(() => document.querySelector(".ib-pane")?.scrollTo(0, 0));
  }, []);
  const closeCard = useCallback(() => {
    if (pushedDetail.current) history.back(); // popstate below does the rest
    else setDetail(false);
  }, []);
  useEffect(() => {
    const onPop = () => {
      pushedDetail.current = false;
      setDetail(false);
      setRejecting(false);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  // back on the list: where it was, with the current card in sight
  useEffect(() => {
    if (showDetail) return;
    const list = document.querySelector(".ib-list");
    if (!list) return;
    list.scrollTop = listScroll.current;
    if (selId) list.querySelector(`[data-key="${CSS.escape(selId)}"]`)?.scrollIntoView({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showDetail]);
  // the list emptied under an open card: drop the history entry it pushed
  useEffect(() => {
    if (detail && !showDetail) closeCard();
  }, [detail, showDetail, closeCard]);

  /* ---------- what is new (lib/attention.ts) ----------
   * A card that has been on screen for a second, with the tab in focus, is
   * seen as of its current version; the row's dot goes, and a plan steps
   * back. On a phone the card is on screen only once opened over the list. */
  const looking = useLooking();
  const onScreen = current && (showDetail || !narrow()) ? current : null;
  const seenTarget = looking && onScreen && isUnseen(onScreen) ? onScreen : null;
  const seenId = seenTarget?.id ?? null;
  const seenVersion = seenTarget?.ts ?? 0;
  useEffect(() => {
    if (!seenId) return;
    const t = setTimeout(() => markSeen(seenId, seenVersion), SEEN_AFTER_MS);
    return () => clearTimeout(t);
  }, [seenId, seenVersion, markSeen]);

  /** open one card from anywhere: a notification, Q */
  const openFromOutside = openCard;
  /** Q, and the toast's Open: the newest unseen card in Needs you */
  const openNewest = useCallback(() => {
    const c = newestUnseen(inboxBy.me);
    if (c) openFromOutside(c.id);
    else toast("Nothing new for you");
  }, [inboxBy, openFromOutside, toast]);
  // the toast's Open is clicked seconds after it was made: it must read the
  // list as it is then, like Q does
  const openNewestNow = useRef(openNewest);
  useEffect(() => {
    openNewestNow.current = openNewest;
  }, [openNewest]);
  const { notifyMode, cycleNotifyMode } = useAttention({
    ready: !!data,
    me: inboxBy.me,
    onScreenId: onScreen?.id ?? null,
    looking,
    onOpen: openFromOutside,
    onOpenNewest: () => openNewestNow.current(),
    toast,
  });

  const { visited, visitSource, doIt, doAll, moveSel, snoozeOptions, waitTomorrow, rejectWith } = useFeedbackLoop({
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
  });

  useStageKeys({
    current,
    keysOpen,
    setKeysOpen,
    rejecting,
    setRejecting,
    waitMode,
    setWaitMode,
    setShowHandled,
    setSelId,
    inboxBy,
    meta,
    bucketOf,
    rejectWith,
    snoozeOptions,
    snooze,
    openNewest,
    cycleNotifyMode,
    doAll,
    doIt,
    moveSel,
    waitTomorrow,
    markIrrelevant,
    visitSource,
    cycleTheme,
    undoLast,
    toast,
  });

  useFocusSelfHeal();

  /* ---------- render ---------- */
  const currentMine = !!current && bucketOf(current) === "me";

  return (
    <>
      <StageHeader
        me={me}
        meta={meta}
        syncing={syncing}
        onSync={syncNow}
        themeMode={themeMode}
        onCycleTheme={cycleTheme}
        notifyLabel={NOTIFY_LABEL[notifyMode]}
        onCycleNotify={cycleNotifyMode}
      />

      <div id="stage" className="stage-inbox">
        {!data && !loadError && (
          <div className="empty">
            <div className="minispin" style={{ width: 26, height: 26, borderWidth: 3 }}></div>
            <div>Pulling Gmail, Linear and Slack…</div>
          </div>
        )}
        {loadError && (
          <div className="empty">
            <h2>Failed to load</h2>
            <div>{loadError}</div>
            <button onClick={() => refetch(false)}>Retry</button>
          </div>
        )}
        {data && (
          <div className={"ib-wrap" + (showDetail ? " ib-detail" : "")}>
            <InboxList
              me={inboxBy.me}
              approve={inboxBy.approve}
              handled={inboxBy.handled}
              showHandled={showHandled}
              selId={selHandled ? selHandled.id : effSelId}
              onSelect={openCard}
              onDoAll={doAll}
              onToggleHandled={() => setShowHandled((v) => !v)}
              activity={activityLine(meta?.activity)}
            />
            <div className="ib-pane">
              <div className="ib-back">
                <button className="ghost" onClick={closeCard} data-testid="back-to-list">
                  ← Inbox
                </button>
                {current && (
                  <span className="ib-pos">
                    {openInbox.findIndex((c) => c.id === current.id) + 1} of {openInbox.length}
                  </span>
                )}
              </div>
              {selHandled ? (
                <HandledPane
                  card={selHandled}
                  onUndo={(id) => {
                    void postDecision(id, "undo", { undoAction: "done" });
                    patchCard(id, { state: "open" });
                    toast("Back in the list");
                  }}
                />
              ) : !current ? (
                <div className="empty ib-none">
                  <div className="big">✓</div>
                  <h2>All clear</h2>
                  <div>Nothing needs you, and nothing is waiting on your OK.</div>
                  {activitySentence(meta?.activity) && (
                    <div className="ib-didwhat" data-testid="empty-activity">
                      {activitySentence(meta?.activity)}{" "}
                      <a href="/assistant">See each one, and tell me where I was wrong ›</a>
                    </div>
                  )}
                </div>
              ) : (
                <>
          <Card
            card={current}
            waitMode={waitMode}
            snoozeOptions={snoozeOptions()}
            fullContent={fullContent[current.id]}
            onDone={() => doIt(current)}
            onWait={() => waitTomorrow(current)}
            onNo={() => (current.proposal ? setRejecting(true) : markIrrelevant(current))}
            primaryLabel={doItLabel(current.proposal, currentMine || visited.has(current.id))}
            primaryShort={doItShort(current.proposal, currentMine || visited.has(current.id))}
            noLabel={currentMine ? "Not mine" : "No"}
            onSnooze={(wakeTs) => snooze(current, wakeTs)}
            onNeedFull={() => loadFull(current)}
            onTriageSaved={() => markDone(current, { quiet: true })}
            onToast={toast}
            onVisitSource={() => visitSource(current, false)}
            onSwipe={(dir) => (dir === "right" ? markDone(current) : setWaitMode(true))}
            plan={
              <ProposalBar
                card={current}
                mine={currentMine}
                rejecting={rejecting}
                handledThere={!currentMine && visited.has(current.id)}
                onReason={(r) => rejectWith(current, r)}
                onCancelReject={() => setRejecting(false)}
              />
            }
          />
                </>
              )}
            </div>
          </div>
        )}
      </div>

      <StageFooter onKeys={() => setKeysOpen(true)} />

      {keysOpen && <KeysSheet onClose={() => setKeysOpen(false)} />}

      <div id="toast" className={(toastMsg ? "show" : "") + (toastAction ? " act" : "")} data-testid="toast">
        {toastMsg}
        {toastAction && (
          <button className="small" data-testid="toast-action" onClick={toastAction.run}>
            {toastAction.label} <span className="kbd">{toastAction.key}</span>
          </button>
        )}
      </div>
    </>
  );
}
