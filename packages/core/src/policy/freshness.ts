import { linearMeta, type CanonicalItem, type RuleSet } from "../contracts";
import { DUE_SOON_MS, dueEndOfDayMs } from "./scoring";

/* ---------- freshness ---------- */

export interface FreshnessState {
  snoozedUntil?: number | null;
  wokeFromWaiting?: boolean;
}

/** stage feed = ts within freshHours OR due/overdue OR woken from waiting */
export function isFresh(
  item: CanonicalItem,
  rules: RuleSet,
  state: FreshnessState = {},
  now = Date.now(),
): boolean {
  if (item.ts >= now - rules.freshHours * 36e5) return true;
  if (state.wokeFromWaiting) return true;
  const meta = linearMeta(item);
  // Triage-status Linear issues are a standing "needs routing" queue —
  // always surface them regardless of age, so the owner works the whole
  // pile from the stage instead of digging through the Older section.
  if (item.source === "linear" && meta.statusType === "triage") return true;
  // A card that exists BECAUSE a notification asked for attention is pending
  // until the owner handles it here, not until a clock runs out. Aged out, it
  // would be unread in Linear and invisible here.
  // Keyed on the KIND, not on age. These leave the stage via Done / Not
  // relevant / Wait here, or via the source's own read state (checkHandled
  // resolves a card once every notification behind it is read in Linear).
  if (item.source === "linear" && (item.kind === "issue_watch" || item.kind === "notification")) {
    return true;
  }
  if (item.source === "linear" && item.kind === "issue_mine" && meta.dueDate) {
    if (dueEndOfDayMs(meta.dueDate) <= now + DUE_SOON_MS) return true;
  }
  return false;
}
