/* ============================================================
 * Text size: one number, the scale on the root font size. Every font
 * size in the app is in rem, so this grows or shrinks the text while
 * paddings, widths and breakpoints stay where they are and the text
 * simply wraps. Per device on purpose (a phone and a laptop want
 * different sizes), so it lives in localStorage, applied before first
 * paint by the boot script in app/layout.tsx.
 * ============================================================ */

export const TEXT_KEY = "mc_text_scale";

/** 70% to 200%: fine steps near normal, bigger ones at the top */
export const TEXT_STEPS = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.75, 2] as const;

export function clampScale(v: unknown): number {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  if (!Number.isFinite(n)) return 1;
  // snap to the nearest step, so a hand-edited value cannot land between
  return TEXT_STEPS.reduce((best, s) => (Math.abs(s - n) < Math.abs(best - n) ? s : best), 1 as number);
}

export function readTextScale(): number {
  try {
    return clampScale(localStorage.getItem(TEXT_KEY) ?? 1);
  } catch {
    return 1;
  }
}

export function applyTextScale(scale: number): number {
  const s = clampScale(scale);
  document.documentElement.style.setProperty("--text-scale", String(s));
  try {
    if (s === 1) localStorage.removeItem(TEXT_KEY);
    else localStorage.setItem(TEXT_KEY, String(s));
  } catch {
    /* storage blocked: the size holds for this tab only */
  }
  window.dispatchEvent(new CustomEvent("mc:text-scale", { detail: s }));
  return s;
}

/** One step bigger (+1) or smaller (-1); returns the new scale. */
export function stepTextScale(dir: 1 | -1): number {
  const cur = readTextScale();
  const i = TEXT_STEPS.indexOf(cur as (typeof TEXT_STEPS)[number]);
  const next = TEXT_STEPS[Math.max(0, Math.min(TEXT_STEPS.length - 1, (i < 0 ? 3 : i) + dir))]!;
  return applyTextScale(next);
}

export const pct = (s: number) => `${Math.round(s * 100)}%`;
