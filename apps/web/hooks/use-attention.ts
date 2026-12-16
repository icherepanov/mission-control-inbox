"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { rowLine } from "@/components/Inbox";
import {
  isUnseen,
  NOTIFY_LABEL,
  nextNotifyMode,
  parseNotifyMode,
  tabTitle,
  toAnnounce,
  wantsPopup,
  wantsSound,
  type NotifyMode,
} from "@/lib/attention";
import { chime } from "@/lib/chime";
import type { FeedCard } from "@/lib/types";
import type { ToastAction } from "@/hooks/use-toast";

const MODE_KEY = "mc_notify";

/** The viewer is looking at this tab: it is visible and has the focus. A card
 * on screen in a window behind Slack is not seen, and it still notifies. */
export function useLooking(): boolean {
  const [looking, setLooking] = useState(false);
  useEffect(() => {
    const check = () => setLooking(document.visibilityState === "visible" && document.hasFocus());
    check();
    window.addEventListener("focus", check);
    window.addEventListener("blur", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("focus", check);
      window.removeEventListener("blur", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  return looking;
}

/**
 * The tab title's count and the notifications (lib/attention.ts says what
 * and when; this says it). A popup is a system notification while the viewer
 * is elsewhere and a toast with Open (Q) while they are here; the card on
 * screen never notifies. Phones need an installed app and a service worker
 * for system notifications, so there only the toast and the sound work, and
 * only while the tab is open.
 */
export function useAttention({
  ready,
  me,
  onScreenId,
  looking,
  onOpen,
  onOpenNewest,
  toast,
}: {
  /** the first feed has landed: until then there is nothing to compare */
  ready: boolean;
  /** Needs you, as on screen */
  me: readonly FeedCard[];
  /** the card actually in front of the viewer, if any */
  onScreenId: string | null;
  looking: boolean;
  /** open this card (a system notification's click) */
  onOpen: (id: string) => void;
  /** open the newest new card (Q, the toast's Open) */
  onOpenNewest: () => void;
  toast: (m: string, action?: ToastAction) => void;
}) {
  const [mode, setMode] = useState<NotifyMode>("off");
  useEffect(() => {
    try {
      setMode(parseNotifyMode(localStorage.getItem(MODE_KEY)));
    } catch {
      /* storage blocked: stays off */
    }
  }, []);

  const unseenCount = useMemo(() => me.filter(isUnseen).length, [me]);
  useEffect(() => {
    document.title = tabTitle(unseenCount);
  }, [unseenCount]);
  useEffect(
    () => () => {
      document.title = tabTitle(0);
    },
    [],
  );

  const said = useRef<Map<string, number> | null>(null);
  useEffect(() => {
    if (!ready) return;
    const r = toAnnounce(said.current, me, looking ? onScreenId : null);
    said.current = r.said;
    if (!r.announce.length || mode === "off") return;
    if (wantsSound(mode)) chime();
    if (!wantsPopup(mode)) return;
    const one = r.announce.length === 1 ? r.announce[0] : null;
    const newest = r.announce.reduce((a, b) => (b.ts > a.ts ? b : a));
    if (looking) {
      toast(one ? `New: ${one.fromName || "Someone"}, ${rowLine(one)}` : `${r.announce.length} new for you`, {
        label: "Open",
        key: "Q",
        run: onOpenNewest,
      });
      return;
    }
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    try {
      const n = one
        ? new Notification(one.fromName || "Mission Control", { body: rowLine(one), tag: one.id, icon: "/apple-icon" })
        : new Notification(`${r.announce.length} new for you`, {
            body: r.announce.map((c) => c.fromName || "Someone").slice(0, 4).join(", "),
            tag: "mc-new",
            icon: "/apple-icon",
          });
      n.onclick = () => {
        window.focus();
        onOpen(newest.id);
        n.close();
      };
    } catch {
      /* a phone browser without a service worker refuses the constructor */
    }
    // the callbacks change identity with the list; the list itself is the trigger
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, me, onScreenId, looking, mode]);

  /** S, and the account menu: off → on → sound only → on with sound */
  const cycleMode = useCallback(() => {
    const next = nextNotifyMode(mode);
    setMode(next);
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {
      /* this tab only */
    }
    // the key press unlocks audio for later, and plays what it sounds like
    if (wantsSound(next)) chime();
    const api = typeof Notification === "undefined" ? null : Notification;
    if (wantsPopup(next) && api?.permission === "default") void api.requestPermission().catch(() => {});
    const blocked = wantsPopup(next) && (!api || api.permission === "denied");
    toast(
      `Notifications: ${NOTIFY_LABEL[next]}` +
        (blocked ? ". This browser blocks them for this site, so only the toast and the tab title will show it" : ""),
    );
  }, [mode, toast]);

  return { notifyMode: mode, cycleNotifyMode: cycleMode };
}
