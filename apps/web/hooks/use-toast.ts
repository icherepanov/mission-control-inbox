"use client";

import { useCallback, useRef, useState } from "react";

/** One button on a toast, with the key that does the same ("Open", Q). */
export interface ToastAction {
  label: string;
  key: string;
  run: () => void;
}

/** The screen's one toast: a message for 2.2 seconds, the newest wins. One
 * with an action stays 6 seconds, long enough to reach its button. */
export function useToast() {
  const [toastMsg, setToastMsg] = useState("");
  const [toastAction, setToastAction] = useState<ToastAction | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toast = useCallback((m: string, action?: ToastAction) => {
    setToastMsg(m);
    setToastAction(action ?? null);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setToastMsg("");
      setToastAction(null);
    }, action ? 6000 : 2200);
  }, []);
  return { toastMsg, toastAction, toast };
}
