/* The scoring policy's public entry. Each name lives in the module beside it:
 *   scoring.ts          scoreItem, its weights and bands, applyDigestUrgency
 *   sender.ts           personSubject, muteKey, isMuteImmune
 *   auto-read-words.ts  the auto-read design note and its word lists
 *   invoice.ts          invoiceDecision
 *   never-clear.ts      gmailClearVeto, the never-clear floor
 *   gmail-clear.ts      isGmailNoiseAutoReadable, gmailClearPath
 *   freshness.ts        isFresh
 *   feed-order.ts       compareFeedCards, SOURCE_RANK */
export { applyDigestUrgency, scoreItem } from "./scoring";
export { isMuteImmune, muteKey, personSubject } from "./sender";
export {
  CALENDAR_RSVP_MARKERS,
  CALENDAR_RSVP_SUBJECTS,
  NO_AUTO_READ_SUBJECTS,
  SAFE_NOISE_SENDERS,
  SAFE_NOISE_SUBJECTS,
} from "./auto-read-words";
export { invoiceDecision } from "./invoice";
export { gmailClearVeto } from "./never-clear";
export {
  digestSaysNothingPending,
  gmailClearPath,
  isGmailNoiseAutoReadable,
  type ClearInputs,
  type ClearPath,
} from "./gmail-clear";
export { isFresh, type FreshnessState } from "./freshness";
export { compareFeedCards, SOURCE_RANK, sourceRank, type OrderableCard } from "./feed-order";
