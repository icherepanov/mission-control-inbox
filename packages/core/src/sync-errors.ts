/* ============================================================
 * What kind of failure a sweep hit. A dead credential and a 503 from the
 * source's edge are both "the sweep failed", but they call for opposite
 * reactions: one needs the person (re-enter the key), the other needs
 * nothing (the next tick retries). Telling the person to fix their key
 * over a transient 503 is the false alarm this module exists to stop.
 * ============================================================ */

export type SyncErrorKind = "credential" | "transient" | "unknown";

const CREDENTIAL = [
  /\b401\b/,
  /\b403\b/,
  /authentication required/i,
  /not authenticated/i,
  /unauthori[sz]ed/i,
  /invalid[_ ]auth/i,
  /invalid (api )?key/i,
  /token[_ ](revoked|expired|invalid)/i,
  /account_inactive/i,
  /missing[_ ]scope/i,
  /invalid_grant/i,
];

const TRANSIENT = [
  /\b50[234]\b/,
  /upstream connect error/i,
  /connection (timeout|reset|refused)/i,
  /reset before headers/i,
  /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND/,
  /fetch failed/i,
  /socket hang up/i,
  /timed? ?out/i,
  /aborted|AbortError/i,
  /rate ?limit|\b429\b|ratelimited/i,
  /service unavailable|bad gateway|gateway time-?out/i,
  /internal server error/i,
];

/** Credential wins over transient when a message matches both — a 401 wrapped
 * in a "fetch failed" is still a dead key. */
/** Checked BEFORE the credential rules: Google answers a quota breach with
 * HTTP 403 (`rateLimitExceeded`, `userRateLimitExceeded`), and a 403 alone
 * would call that a dead key. */
const RATE_LIMIT = [/rate ?limit/i, /ratelimited/i, /\b429\b/, /quota/i, /too many requests/i];

export function classifySyncError(message: string): SyncErrorKind {
  const m = message ?? "";
  if (RATE_LIMIT.some((re) => re.test(m))) return "transient";
  if (CREDENTIAL.some((re) => re.test(m))) return "credential";
  if (TRANSIENT.some((re) => re.test(m))) return "transient";
  return "unknown";
}

/** Consecutive transient failures before a lane is declared failing (red). The
 * 5-minute cron makes this a quarter of an hour of silence — long enough that
 * it is not a blip, short enough that a dead service is still caught quickly. */
export const TRANSIENT_FAILURES_BEFORE_ERROR = 3;
