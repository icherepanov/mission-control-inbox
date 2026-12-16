/** Thrown by poll()/backfill() when Gmail credentials are missing or rejected. */
export class AdapterAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AdapterAuthError";
  }
}

/** Best-effort HTTP status extraction from a googleapis/gaxios error. */
export function statusOf(err: unknown): number | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const e = err as {
    code?: number | string;
    status?: number | string;
    response?: { status?: number };
  };
  const candidates = [e.response?.status, e.status, e.code];
  for (const c of candidates) {
    const n = typeof c === "number" ? c : Number(c);
    if (Number.isFinite(n) && n >= 100 && n <= 599) return n;
  }
  return undefined;
}

export function isAuthFailure(err: unknown): boolean {
  const status = statusOf(err);
  if (status === 401 || status === 403) return true;
  const msg =
    typeof err === "object" && err !== null && "message" in err
      ? String((err as { message: unknown }).message)
      : "";
  return /invalid_grant|invalid_client|unauthorized/i.test(msg);
}

export function isNotFound(err: unknown): boolean {
  return statusOf(err) === 404;
}

export interface GoogleFailure {
  message: string;
  /** the stored grant lacks a scope (or was revoked) — one re-consent fixes it */
  needsReconnect?: boolean;
  /** the API itself is switched off in the Google Cloud project — no amount of
   * reconnecting helps; somebody has to enable it in the console */
  apiDisabled?: boolean;
  /** the console page that turns it on, straight from Google's own message */
  enableUrl?: string;
}

/**
 * Why a Google call failed, in terms the UI can act on. The distinction that
 * matters: a DISABLED API and a MISSING SCOPE both come back as 403, and
 * telling someone to "reconnect Google" when the Calendar API was never
 * switched on sends them round a loop that cannot fix anything.
 */
export function classifyGoogleFailure(err: unknown): GoogleFailure {
  const message = err instanceof Error ? err.message : String(err);
  if (/has not been used in project|accessNotConfigured|SERVICE_DISABLED|is disabled/i.test(message)) {
    // greedy to the end of the URL, then drop the sentence's trailing period
    const url = /https:\/\/console\.(?:developers|cloud)\.google\.com\/\S+/.exec(message);
    const enableUrl = url?.[0].replace(/[.,;)]+$/, "");
    return { message, apiDisabled: true, ...(enableUrl ? { enableUrl } : {}) };
  }
  if (isAuthFailure(err) || /insufficient|scope|forbidden|invalid_grant|unauthorized/i.test(message)) {
    return { message, needsReconnect: true };
  }
  return { message };
}

/** Re-throw auth failures as AdapterAuthError, pass everything else through. */
export function normalizeError(err: unknown): never {
  if (err instanceof AdapterAuthError) throw err;
  if (isAuthFailure(err)) {
    const msg =
      typeof err === "object" && err !== null && "message" in err
        ? String((err as { message: unknown }).message)
        : String(err);
    throw new AdapterAuthError(`gmail credentials rejected: ${msg}`);
  }
  throw err;
}
