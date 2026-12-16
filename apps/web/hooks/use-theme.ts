"use client";

import { useCallback, useEffect, useState } from "react";

const THEMES = ["auto", "light", "dark"] as const;
const KEY = "mc_theme";

/** Puts a mode on <html>: auto follows the system. */
export function applyTheme(mode: string): void {
  const eff = mode === "auto" ? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : mode;
  document.documentElement.setAttribute("data-theme", eff);
}

/** The mode this browser chose (mc_theme), applied. ThemeSync calls it on
 * every page and on every system change. */
export function applyStoredTheme(): void {
  let mode = "auto";
  try {
    mode = localStorage.getItem(KEY) || "auto";
  } catch {
    /* storage blocked: follow the system */
  }
  applyTheme(mode);
}

/** Light, dark, or the system's (T cycles). The choice lives in this
 * browser (mc_theme); the boot script in layout.tsx applies it before
 * first paint and ThemeSync keeps it on every page. */
export function useTheme(toast: (m: string) => void) {
  const [themeMode, setThemeMode] = useState<string>("auto");
  useEffect(() => {
    setThemeMode(localStorage.getItem(KEY) || "auto");
  }, []);
  const cycleTheme = useCallback(() => {
    setThemeMode((prev) => {
      const next = THEMES[(THEMES.indexOf(prev as (typeof THEMES)[number]) + 1) % THEMES.length];
      localStorage.setItem(KEY, next);
      applyTheme(next);
      toast("Appearance: " + next);
      return next;
    });
  }, [toast]);
  return { themeMode, cycleTheme };
}
