"use client";

import { useEffect, useRef, useState } from "react";
import type { FeedCard } from "@/lib/types";

/* ============================================================
 * One fetch per card VERSION for the panels that hang off a card
 * (routing proposal, invite triage, invoice approval).
 *
 * Cards remount on every j/k step, so each panel needs a cache
 * that outlives the component, but only for SUCCESSES: a cached
 * failure would let one dropped request hide that panel for the
 * rest of the page's life (no routing chip, no RSVP).
 * ============================================================ */

/** undefined = still loading · null = nothing to show */
export type PanelState<T> = T | null | undefined;

const caches = new Map<string, Map<string, unknown>>();
/** requests already on the wire, so a second mount joins instead of doubling */
const inflight = new Map<string, Promise<unknown>>();

function cacheFor(namespace: string): Map<string, unknown> {
  let c = caches.get(namespace);
  if (!c) {
    c = new Map<string, unknown>();
    caches.set(namespace, c);
  }
  return c;
}

/**
 * The card version this panel's data belongs to. `sourceMeta.key` rides along
 * because a Linear card's identifier can change under the same item id, and a
 * proposal computed for the old one is stale.
 */
export function cardVersion(c: FeedCard): string {
  return `${c.id}|${c.sourceMeta.key ?? ""}|${c.ts}`;
}

/**
 * Fetch once per card version, remember the answer, and hand back a `patch`
 * for the cases where the panel itself changes the truth (answering an invite).
 *
 * `fetcher` returns null for "nothing to show here". A throw — or anything it
 * turns into a rejection — leaves the cache untouched so stepping back onto
 * the card retries instead of showing an empty panel forever.
 *
 * Concurrent mounts of the same card share one request; the signal is passed
 * for callers that want it, but the request outlives the component so a quick
 * j-then-k does not throw away work already paid for.
 */
export function useCardPanel<T>(
  namespace: string,
  c: FeedCard,
  fetcher: (signal: AbortSignal) => Promise<T | null>,
  /** false = do not fetch yet (the caller will flip it when the person asks).
   * A panel whose fetch costs a model call should not spend one just because a
   * card scrolled past: ten meeting cards meant ten extractions for a queue
   * somebody was walking through. */
  enabled = true,
): { data: PanelState<T>; patch: (next: T) => void; key: string } {
  const key = cardVersion(c);
  const cache = cacheFor(namespace);
  const [data, setData] = useState<PanelState<T>>(
    cache.has(key) ? (cache.get(key) as T | null) : undefined,
  );
  // the fetcher closes over props; keep the latest without re-running the effect
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    if (cache.has(key)) {
      setData(cache.get(key) as T | null);
      return;
    }
    if (!enabled) return;
    let alive = true;
    setData(undefined);
    // One request per key even when the component mounts twice (React's dev
    // double-invoke, a remount mid-transition): the second mount awaits the
    // first request instead of paying for another. The request is deliberately
    // NOT aborted on unmount — stepping j then k would otherwise cancel the
    // work and arrive back at an empty panel.
    const wireKey = `${namespace}|${key}`;
    let promise = inflight.get(wireKey);
    if (!promise) {
      promise = fetcherRef.current(new AbortController().signal).then((value) => {
        // cache SUCCESSES only — a failure must stay retryable
        cache.set(key, value ?? null);
        return value ?? null;
      });
      inflight.set(wireKey, promise);
      void promise.catch(() => {}).finally(() => inflight.delete(wireKey));
    }
    promise
      .then((value) => {
        if (alive) setData((value ?? null) as T | null);
      })
      .catch(() => {
        if (alive) setData(null);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);

  const patch = (next: T) => {
    cache.set(key, next);
    setData(next);
  };

  return { data, patch, key };
}

/** POST helper for panel fetchers: JSON in, JSON out, null on a non-2xx. */
export async function postPanel<T>(
  url: string,
  body: unknown,
  signal: AbortSignal,
): Promise<T | null> {
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  // a non-2xx is a FAILURE, not an empty answer: throwing keeps it out of the
  // cache so the next visit to the card tries again
  if (!r.ok) throw new Error(`${url} -> ${r.status}`);
  return (await r.json()) as T;
}
