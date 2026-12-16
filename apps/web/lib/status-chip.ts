/* ============================================================
 * The Linear status chip on a card's header. A notification card
 * ("Dane commented", "@mention") says nothing about whether the issue
 * itself is still open, and opening Linear just to check costs a click.
 * The sweep already stores the issue's state on every card
 * (sourceMeta.status + statusType, refreshed each sweep), so the chip
 * only has to render it: green ✓ for done, red ✕ for canceled, so a
 * closed task is readable at a glance without leaving the card.
 * ============================================================ */

const KNOWN_TYPES = new Set([
  "triage",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
]);

export function issueStatusChip(
  meta: Record<string, unknown>,
): { label: string; cls: string } | null {
  const status = String(meta.status ?? "").trim();
  if (!status) return null;
  const type = String(meta.statusType ?? "");
  const mark = type === "completed" ? "✓ " : type === "canceled" ? "✕ " : "";
  return {
    label: mark + status,
    cls: "st-" + (KNOWN_TYPES.has(type) ? type : "other"),
  };
}
