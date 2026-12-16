"use client";

import { useEffect, useState } from "react";

/** Is the primary input a touch screen? Drives the mobile affordances:
 * the card's AI button becomes typed "Command" instead of "Voice", and
 * titles stop referencing keys nobody can press. CSS handles the layout
 * side with the same (pointer: coarse) query, so the two never disagree.
 * Starts false (SSR-safe) and settles on mount. */
export function useIsCoarse(): boolean {
  const [coarse, setCoarse] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(pointer: coarse)");
    setCoarse(mq.matches);
    const onChange = () => setCoarse(mq.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);
  return coarse;
}
