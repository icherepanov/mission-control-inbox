/** how many channels the cursor remembers before the oldest are dropped */
export const DM_SEEN_MAX = 300;

/** conversations.list pages to walk (200 per page). A hard bound so a huge
 * workspace can't blow the function budget. */
export const CONVERSATION_LIST_PAGES = 10;
/** pages of DM search to walk (100 messages each): the window is a few days, so
 * this covers a very busy account. */
export const DM_SEARCH_PAGES = 3;
/** conversations to read history for per sweep, busiest first. Search names
 * only the DMs that actually moved, so this cap is a rate-limit backstop rather
 * than a real limit. */
export const DM_HISTORY_CAP = 40;
/** how many conversations the no-search fallback is allowed to read blind */
export const DM_FALLBACK_CAP = 40;
/** context fetches per sweep (one Tier-3 call each, newest mentions first).
 * The sweep re-runs every minute while the app is open, so this is a
 * recurring cost — but skipping context based on age would strip it from a
 * card once the mention got old, flip-flopping the stored content. */
export const CONTEXT_FETCH_CAP = 12;
/** @here/@channel/@everyone plus one per user group the owner is in: searches per sweep */
export const ADDRESSED_QUERY_CAP = 8;
/** threads the owner wrote in, read per sweep for unread replies (one
 * Tier-3 conversations.replies each, newest first) */
export const FOLLOWED_THREAD_CAP = 10;
/** how many messages BEFORE an in-channel mention to pull as context */
export const CONTEXT_BEFORE_LIMIT = 5;
/** how much of a thread to pull for a threaded mention. Slack returns a
 * thread oldest-first (parent included), so this covers typical threads
 * whole; on a longer one the tail is missing but the mention itself is
 * already in the pool from search. */
export const THREAD_CONTEXT_LIMIT = 30;
/** conversations.info calls per sweep. A Tier-3 rate-limit budget, not a
 * correctness bound — spent newest-activity-first. */
export const READ_MARK_CAP = 25;
/** per-request deadline for every Slack Web API call */
export const SLACK_REQUEST_TIMEOUT_MS = 20_000;
/** how long a FAILED display-name lookup is remembered before retrying */
export const NAME_RETRY_MS = 5 * 60_000;
