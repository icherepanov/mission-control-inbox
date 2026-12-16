/* ============================================================
 * The one way the browser calls this app's own API.
 *
 * POST as JSON, parse the reply even when it failed, and throw the
 * server's own `error` sentence (the one the route wrote for a
 * person to read) or a fallback when there was none. Copies of this
 * in every panel would drift, so the contract lives in one place:
 * use it for every call to /api from the browser.
 *
 * The exceptions, each for a reason: hooks/use-feed.ts (aborts superseded
 * reads and drops stale ones by generation, redirects on 401), lib/track.ts
 * (keepalive, fire and forget), lib/dictation.ts (uploads audio as form
 * data), the gate form (a plain form post). Some calls in onboarding,
 * connections, admin, InviteTriage and Stage use fetch directly: move
 * them here when you touch them.
 * ============================================================ */

/** The server said no. `message` is the route's own sentence when it sent
 * one, so it can go straight into a toast. */
export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

export interface ApiOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  /** sent as JSON; omitted for GET */
  body?: unknown;
  /** what to say when the server fails without a sentence of its own */
  fallback?: string;
  signal?: AbortSignal;
}

/** Call an API route and return its parsed JSON, or throw ApiError. */
export async function api<T = Record<string, unknown>>(url: string, opts: ApiOptions = {}): Promise<T> {
  const method = opts.method ?? (opts.body === undefined ? "GET" : "POST");
  const res = await fetch(url, {
    method,
    ...(opts.body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(opts.body) }),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  // parsed even on failure: the error sentence lives in the body. A gateway
  // timeout or a crash answers with an empty or HTML body instead, and
  // res.json() would then throw the useless "Unexpected end of JSON input".
  const text = await res.text();
  let json = {} as T & { error?: unknown };
  let parsed = !text;
  if (text) {
    try {
      json = JSON.parse(text) as T & { error?: unknown };
      parsed = true;
    } catch {
      /* not JSON: said below */
    }
  }
  const timedOut = res.status === 504 || res.status === 502 || res.status === 408;
  if (!parsed || (timedOut && !text)) {
    throw new ApiError(
      timedOut
        ? "It took too long to answer — try again (it usually works the second time)."
        : (opts.fallback ?? `Server returned an invalid response (HTTP ${res.status}) — try again.`),
      res.status,
      text,
    );
  }
  if (!res.ok) {
    const said = typeof json?.error === "string" && json.error ? json.error : null;
    throw new ApiError(said ?? opts.fallback ?? `HTTP ${res.status}`, res.status, json);
  }
  return json;
}
