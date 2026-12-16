"use client";

import { useEffect, type Dispatch, type SetStateAction } from "react";
import type { FeedCard, FeedMeta } from "@/lib/types";
import { isSystemChord, isTypingTarget, logicalKey, targetHandlesKey } from "@/lib/keymap";
import { reasonsFor } from "../Inbox";
import { APP_VERSION } from "@/lib/version";
import { pct, stepTextScale } from "@/lib/text-size";
import type { InboxSection, InboxView } from "@/lib/inbox-view";
import type { useAttention } from "@/hooks/use-attention";
import type { useTheme } from "@/hooks/use-theme";
import type { useToast } from "@/hooks/use-toast";
import { track } from "@/lib/track";
import type { useDecisions } from "./use-decisions";
import type { useFeedbackLoop } from "./use-feedback-loop";

type Decisions = ReturnType<typeof useDecisions>;
type FeedbackLoop = ReturnType<typeof useFeedbackLoop>;

/** Every key on the inbox screen (the keys sheet lists them all). */
export function useStageKeys({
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
}: {
  current: FeedCard | null;
  keysOpen: boolean;
  setKeysOpen: Dispatch<SetStateAction<boolean>>;
  rejecting: boolean;
  setRejecting: Dispatch<SetStateAction<boolean>>;
  waitMode: boolean;
  setWaitMode: Dispatch<SetStateAction<boolean>>;
  setShowHandled: Dispatch<SetStateAction<boolean>>;
  setSelId: Dispatch<SetStateAction<string | null>>;
  inboxBy: InboxView;
  meta: FeedMeta | undefined;
  bucketOf: (c: FeedCard) => InboxSection;
  rejectWith: FeedbackLoop["rejectWith"];
  snoozeOptions: FeedbackLoop["snoozeOptions"];
  snooze: Decisions["snooze"];
  openNewest: () => void;
  cycleNotifyMode: ReturnType<typeof useAttention>["cycleNotifyMode"];
  doAll: FeedbackLoop["doAll"];
  doIt: FeedbackLoop["doIt"];
  moveSel: FeedbackLoop["moveSel"];
  waitTomorrow: FeedbackLoop["waitTomorrow"];
  markIrrelevant: Decisions["markIrrelevant"];
  visitSource: FeedbackLoop["visitSource"];
  cycleTheme: ReturnType<typeof useTheme>["cycleTheme"];
  undoLast: Decisions["undoLast"];
  toast: ReturnType<typeof useToast>["toast"];
}) {
  /* ---------- keyboard (reference keymap) ----------
   * Every comparison goes through logicalKey(), so a shortcut is bound to the
   * PHYSICAL key and survives switching the input language: lib/keymap.ts says
   * why reading e.key breaks every letter shortcut on a non-Latin layout. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // ignore key auto-repeat: a held key fires once
      if (e.repeat) return;
      // ⌘/⌃/⌥ chords belong to the OS and the browser (⌘Space switches the
      // input language on macOS), never to the stage.
      if (isSystemChord(e)) return;
      const target = e.target as HTMLElement;
      if (isTypingTarget(target)) return;
      const k = logicalKey(e);
      // a focused button/summary/video acts on Enter or Space by itself; doing
      // it again here would cancel the native effect out
      if (targetHandlesKey(target, k)) return;
      // every key that reaches the stage is counted, without content, so
      // usage can show which keys earn their place
      if (k.length === 1 || k === "Enter" || k === "Escape") {
        track(`key.${e.shiftKey && /[a-z]/.test(k) ? "shift+" : ""}${k === " " ? "space" : k}`);
      }
      if (keysOpen) {
        if (k === "Escape" || k === "?") setKeysOpen(false);
        return;
      }
      const c = current;
      /* The reason picker (X) owns the digits while it is open. */
      if (rejecting && c) {
        const reasons = reasonsFor(bucketOf(c) === "me");
        const n = /^[1-9]$/.test(k) ? Number(k) : 0;
        if (n && reasons[n - 1]) {
          e.preventDefault();
          rejectWith(c, reasons[n - 1]);
          return;
        }
        if (k === "Escape" || k === "x") {
          setRejecting(false);
          return;
        }
      }
      /* The wait menu (Later) owns the digits while it is open, like the
       * reason picker: it comes before the jump keys, which also use 1–4. */
      if (waitMode && c) {
        if (k === "Escape") {
          setWaitMode(false);
          return;
        }
        const opt = snoozeOptions().find((o) => o[0] === k);
        if (opt) {
          e.preventDefault();
          snooze(c, opt[2]);
          return;
        }
      }
      /* 1 first of Needs you · 2 first of I'll handle · 3 Closed today
       * (fold/unfold). One list, so these jump, not switch. */
      if (!e.shiftKey && /^[1-3]$/.test(k)) {
        e.preventDefault();
        setRejecting(false);
        if (k === "3") setShowHandled((v) => !v);
        else {
          const first = (k === "1" ? inboxBy.me : inboxBy.approve)[0];
          if (first) setSelId(first.id);
        }
        return;
      }
      // Q: the newest card for you; S: how new ones are announced
      if (k === "q") {
        e.preventDefault();
        setRejecting(false);
        openNewest();
        return;
      }
      if (k === "s") {
        e.preventDefault();
        cycleNotifyMode();
        return;
      }
      // ? : the sheet with every key
      if (k === "?") {
        e.preventDefault();
        setKeysOpen(true);
        return;
      }
      // Shift+D: every plan in I'll handle
      if (k === "d" && e.shiftKey) {
        e.preventDefault();
        doAll();
        return;
      }
      // D: do it. The plan on an I'll-handle card, done on your own.
      if (k === "d" && c) {
        e.preventDefault();
        doIt(c);
        return;
      }
      // X: no, and why (digits pick the reason)
      if (k === "x" && c?.proposal) {
        e.preventDefault();
        setRejecting(true);
        return;
      }
      // A/E are the left-hand twins of j/k: D/X/W/S already sit under the
      // left hand, so the whole loop runs one-handed
      // Shift+E / Shift+A: text bigger / smaller (E is "up", A is "down"
      // when they walk the list, so the shifted pair reads the same way)
      if ((k === "e" || k === "a") && e.shiftKey) {
        e.preventDefault();
        toast("Text " + pct(stepTextScale(k === "e" ? 1 : -1)));
        return;
      }
      if (["ArrowDown", "ArrowRight", "j", "a"].includes(k)) {
        e.preventDefault();
        moveSel(1);
      } else if (["ArrowUp", "ArrowLeft", "k", "e"].includes(k)) {
        e.preventDefault();
        moveSel(-1);
      } else if ((k === "Enter" || k === "f") && c) {
        // F is the left-hand twin of Enter: Full details
        window.dispatchEvent(new Event("mc:details-toggle"));
      } else if (k === "w" && c) waitTomorrow(c);
      else if (k === "x" && c) markIrrelevant(c);
      else if ((k === "o" || k === "g") && c?.url) {
        // open in the source app — G (Go) is the left-hand key, O the
        // original alias, so the whole loop stays under one hand
        visitSource(c);
      } else if (k === "t") cycleTheme();
      // B takes the new version, exactly like the "Update" chip — and only
      // while that chip is showing. Left hand, like every other shortcut.
      else if (k === "b" && meta?.version && meta.version !== APP_VERSION) {
        window.location.reload();
      }
      else if (k === "z") undoLast();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [current, keysOpen, waitMode, meta, markIrrelevant, moveSel, visitSource, waitTomorrow, snooze, snoozeOptions, cycleTheme, undoLast, toast, rejecting, bucketOf, rejectWith, inboxBy, doIt, doAll, openNewest, cycleNotifyMode, setKeysOpen, setRejecting, setWaitMode, setShowHandled, setSelId]);
}

/** Focus goes back to the page after a click, so the keys keep working. */
export function useFocusSelfHeal() {
  /* ---------- focus self-heal ---------- */
  useEffect(() => {
    const down = (e: PointerEvent) => {
      // never steal focus from a form control — doing so collapses an
      // open native <select> dropdown mid-click (the "blinking" bug)
      if ((e.target as HTMLElement).closest("textarea,input,select,button,label,a,[contenteditable]")) return;
      setTimeout(() => {
        try {
          window.focus();
          document.body.focus();
        } catch {
          /* a browser that refuses focus() is not a failure worth reporting */
        }
      }, 0);
    };
    document.addEventListener("pointerdown", down);
    return () => document.removeEventListener("pointerdown", down);
  }, []);
}
