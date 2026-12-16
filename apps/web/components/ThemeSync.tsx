"use client";

import { useEffect } from "react";
import { applyStoredTheme } from "@/hooks/use-theme";
import { readTextScale } from "@/lib/text-size";

/* The theme and text size, on every page. The boot script in layout.tsx
 * sets them before first paint, but React owns <html>: whenever it renders
 * the page itself instead of reusing the server's (a hydration mismatch
 * does that), it puts back the layout's data-theme="light" and drops the
 * text size. This re-applies both once React is done, and follows the
 * system setting in auto. */
export default function ThemeSync() {
  useEffect(() => {
    applyStoredTheme();
    const scale = readTextScale();
    if (scale !== 1) document.documentElement.style.setProperty("--text-scale", String(scale));
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener?.("change", applyStoredTheme);
    return () => mq.removeEventListener?.("change", applyStoredTheme);
  }, []);
  return null;
}
