/* ============================================================
 * Shared plumbing for the two cron entrypoints (/api/cron/sync,
 * /api/cron/learn). Both fan out over every onboarded user, so both
 * need the same three things: a caller check, a per-user ceiling so
 * one stuck user cannot eat the whole invocation, and a status code
 * that tells the truth when everything failed.
 * ============================================================ */

import { jsonError } from "./http";
import { safeEqual } from "./safe-equal";

/** Bearer check against CRON_SECRET, compared in constant time so the
 * comparison cannot leak the secret's prefix through timing. */
export function authorizeCron(req: Request): Response | null {
  const secret = process.env.CRON_SECRET;
  const offered = req.headers.get("authorization") ?? "";
  if (!secret || !safeEqual(offered, `Bearer ${secret}`)) {
    return jsonError("unauthorized", 401);
  }
  return null;
}

/** Run `fn` with a hard ceiling. The timer is always cleared, so a pending
 * timeout never keeps the invocation alive after the work finished.
 *
 * Racing does not cancel the underlying work — the per-call AbortSignal in the
 * LLM gateway and the adapter fetch deadlines do that. What this guarantees is
 * that the fan-out returns and the summary log always gets written, instead of
 * the platform killing the invocation with no record of which user hung. */
export async function withDeadline<T>(
  ms: number,
  label: string,
  fn: () => Promise<T>,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} exceeded ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Did this user's run fail outright? */
function isFailure(v: unknown): boolean {
  if (!v || typeof v !== "object") return false;
  const rec = v as Record<string, unknown>;
  if ("error" in rec) return true;
  // sweepSource swallows every adapter failure into sweeps[].error and returns
  // a normal-looking result, so a user whose every source failed carries no
  // top-level error.
  const sweeps = rec.sweeps;
  if (Array.isArray(sweeps) && sweeps.length > 0) {
    return sweeps.every(
      (s) => !!s && typeof s === "object" && !!(s as Record<string, unknown>).error,
    );
  }
  return false;
}

/** Cron result shape. A 200 {ok:true} when every single user errored would
 * make a totally broken sync look healthy in the cron dashboard and in any
 * uptime check pointed at it. */
export function cronResponse(
  perUser: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): Response {
  const results = Object.values(perUser);
  const failed = results.filter(isFailure).length;
  const allFailed = results.length > 0 && failed === results.length;
  return Response.json(
    { ok: !allFailed, users: results.length, failed, ...extra, perUser },
    { status: allFailed ? 500 : 200 },
  );
}

/**
 * Run `fn` over `items` with at most `limit` in flight, and stop STARTING new
 * ones once `startBudgetMs` has passed. Items never started come back in
 * `skipped`, so the caller can log them and the next tick picks them up.
 *
 * Why: each user's pass holds several connections and several external calls.
 * All users at once over a 10-connection pool would starve each other past
 * maxDuration, and the platform would kill the invocation with no summary.
 */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
  opts: { startBudgetMs?: number; now?: () => number } = {},
): Promise<{ results: Map<T, R>; skipped: T[] }> {
  const now = opts.now ?? Date.now;
  const started = now();
  const results = new Map<T, R>();
  const skipped: T[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      if (opts.startBudgetMs !== undefined && now() - started > opts.startBudgetMs) {
        skipped.push(item);
        continue;
      }
      results.set(item, await fn(item));
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return { results, skipped };
}
