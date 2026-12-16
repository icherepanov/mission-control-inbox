"use client";

import dynamic from "next/dynamic";

/* Panels a card opens only sometimes (an invite, an invoice) load on
 * demand. prefetchPanels() warms them once the screen is idle, so they show
 * at once when a card needs one. */
const PANELS = {
  invite: () => import("../InviteTriage"),
  invoice: () => import("../InvoiceApproval"),
};

export const InviteTriage = dynamic(PANELS.invite, { ssr: false });
export const InvoiceApproval = dynamic(PANELS.invoice, { ssr: false });

let panelsWarm = false;
export function prefetchPanels(): void {
  if (panelsWarm) return;
  panelsWarm = true;
  const warm = () => Object.values(PANELS).forEach((load) => void load().catch(() => {}));
  if ("requestIdleCallback" in window) window.requestIdleCallback(warm, { timeout: 3000 });
  else setTimeout(warm, 1500);
}
