"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api-client";
import type { FeedCard, FeedResponse } from "@/lib/types";

/** How many 20s polls to spend waiting for a digest that may never land. An
 * item the model refuses keeps pendingEnrichment above zero forever, and an
 * unbounded poll then runs for the life of the tab. */
const PENDING_POLL_LIMIT = 15;

/** Marks made in this tab override the server's until the server has them: a feed
 * read that went out before the mark landed would bring the "new" dot back. */
function withSeenMarks(cards: FeedCard[], marks: Map<string, number>): FeedCard[] {
  if (!marks.size) return cards;
  return cards.map((c) => {
    const m = marks.get(c.id);
    if (m === undefined) return c;
    if (c.seenTs !== undefined && c.seenTs >= m) {
      marks.delete(c.id); // the server caught up
      return c;
    }
    return { ...c, seenTs: m };
  });
}

/* ============================================================
 * The feed on screen: loading it, keeping it fresh, and changing it locally.
 *
 * Feed reads are racy by nature: several independent triggers (mount, the
 * polls, focus, visibilitychange, the live tick, sync, a triage save) can
 * have requests in flight at once, and every local decision changes state
 * the server does not know about yet. A response older than the newest
 * request, or older than the last local change, is stale and dropped:
 * otherwise a slow /api/feed brings back a card the user just closed.
 *
 * THE RULE: every local change to the cards goes through `mutate` (or
 * patchCard/patchCards, built on it). It bumps the generation that marks
 * in-flight reads stale. A setData anywhere else reintroduces that bug.
 * ============================================================ */
export function useFeed(toast: (m: string) => void) {
  const [data, setData] = useState<FeedResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const feedGen = useRef(0);
  const feedAbort = useRef<AbortController | null>(null);
  const lastRefetchAt = useRef(0);
  /** has a feed payload ever landed (drives whether a silent failure is shown) */
  const hasData = useRef(false);
  /** a live sweep is in flight / when the last one finished */
  const liveTicking = useRef(false);
  const lastLiveTick = useRef(0);
  /** cards looked at in this tab, by the version seen (markSeen) */
  const seenMarks = useRef(new Map<string, number>());

  const cards = useMemo(() => data?.cards ?? [], [data]);
  const meta = data?.meta;

  const refetch = useCallback(async (silent = true) => {
    feedAbort.current?.abort();
    const ac = new AbortController();
    feedAbort.current = ac;
    const gen = ++feedGen.current;
    lastRefetchAt.current = Date.now();
    try {
      // the viewer's UTC offset: "today" in the activity counts is their day
      const res = await fetch(`/api/feed?tz=${new Date().getTimezoneOffset()}`, { signal: ac.signal });
      // a superseded read must not act at all — not even on its own failure,
      // which would otherwise show "Failed to load" over a feed a newer read
      // had already rendered
      if (gen !== feedGen.current) return;
      if (res.status === 401) {
        window.location.href = "/login";
        return;
      }
      if (!res.ok) throw new Error("feed " + res.status);
      const json = (await res.json()) as FeedResponse;
      // a newer read started, or the user acted locally, while this was in
      // flight — this payload is already out of date
      if (gen !== feedGen.current) return;
      hasData.current = true;
      setData({ ...json, cards: withSeenMarks(json.cards, seenMarks.current) });
      setLoadError(null);
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      // Surface it when there is nothing on screen yet, even for a background
      // read: the first load can be superseded by a poll, and if that poll then
      // fails silently the stage would sit on its spinner forever.
      const blank = !hasData.current;
      if (!silent || blank) {
        setLoadError(e instanceof Error ? e.message : "load failed");
        toast("Load failed");
      }
    }
  }, [toast]);

  /** Collapse duplicate triggers: returning to a tab fires BOTH focus and
   * visibilitychange, and one read is enough. */
  const refetchSoon = useCallback(
    (minGapMs = 3000) => {
      if (Date.now() - lastRefetchAt.current < minGapMs) return;
      void refetch();
    },
    [refetch],
  );

  /** the wake-up variant of Sync: full sweep without the result toast —
   * coming back to a slept tab should feel like nothing happened except
   * fresh data */
  const syncingRef = useRef(false);
  const syncNowQuiet = useCallback(() => {
    if (syncingRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    fetch("/api/sync", { method: "POST" })
      .then(() => refetch())
      .catch(() => {})
      .finally(() => {
        syncingRef.current = false;
        setSyncing(false);
      });
  }, [refetch]);

  useEffect(() => () => feedAbort.current?.abort(), []);

  useEffect(() => {
    refetch(false).catch(() => {});
  }, [refetch]);

  // Poll while digests are pending so headlines fill in as jobs land them.
  // Bounded on purpose: an item the model never answers keeps pendingEnrichment
  // above zero forever, and an unbounded 20s poll then runs for the life of the
  // tab — hidden included.
  // The counter lives in a ref, not the closure: `meta` is a dependency and
  // every refetch replaces it, so a local `let ticks` would be reset by the
  // very polls it is meant to count — leaving the "bound" doing nothing.
  const pendingTicks = useRef(0);
  useEffect(() => {
    if (!meta || meta.pendingEnrichment === 0) {
      pendingTicks.current = 0; // digests landed; the next stall starts fresh
      return;
    }
    if (pendingTicks.current >= PENDING_POLL_LIMIT) return; // already gave up
    const t = setInterval(() => {
      if (document.hidden) return; // a frozen tab has nothing to show anyway
      pendingTicks.current += 1;
      if (pendingTicks.current >= PENDING_POLL_LIMIT) {
        clearInterval(t); // ~5 minutes; the 60s poll below still refreshes
        return;
      }
      void refetch();
    }, 20000);
    return () => clearInterval(t);
  }, [meta, refetch]);

  // background crons sweep the sources server-side; keep the stage in
  // sync with a gentle poll. Skipped when any other path read the feed in the
  // last 45s: with Slack or Gmail connected the live tick below already reads
  // it every minute while the tab is visible. A hidden tab reads too: its
  // title counts what is new in Needs you and its notifications fire from
  // here, and both are for exactly when the viewer is looking elsewhere.
  // Only the read: the live sweeps stay visible-only, and the 5-minute cron
  // keeps the sources current.
  useEffect(() => {
    const t = setInterval(() => refetchSoon(45_000), 60000);
    return () => clearInterval(t);
  }, [refetchSoon]);

  // instant refresh the moment the owner comes back to the app — no buttons.
  // And when the tab slept long enough that the sources themselves are stale
  // (browsers freeze background timers), kick a FULL sweep, not just a read.
  const lastSyncRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    lastSyncRef.current = meta?.lastSyncTs;
  }, [meta?.lastSyncTs]);
  useEffect(() => {
    const onVisible = () => {
      // both events fire on a tab return; refetchSoon collapses them into one
      if (document.visibilityState !== "visible") return;
      refetchSoon();
      const ts = lastSyncRef.current;
      if (ts !== undefined && Date.now() - ts > 6 * 60_000) syncNowQuiet();
    };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refetchSoon, syncNowQuiet]);

  // near-real-time Slack AND email: while the app is open, sweep every ~60s (and
  // on open / refocus) so DMs, mentions and new mail land here without a trip to
  // Slack or Gmail. New mail is triaged on arrival — cleared if nothing is
  // pending, otherwise a card. Gmail's incremental sync is a single API call
  // when nothing changed, so adding it is nearly free. Guarded against overlap
  // and against a refocus paying for a sweep that just ran; the 5-minute cron
  // still covers the app-closed case.
  const liveSources = [
    meta?.sources?.slack ? "slack" : null,
    meta?.sources?.gmail ? "gmail" : null,
  ].filter(Boolean) as string[];
  const liveKey = liveSources.join(",");
  useEffect(() => {
    if (!liveKey) return;
    const tick = async () => {
      if (document.hidden || liveTicking.current) return;
      // a full Slack sweep costs a search + a conversations.list walk + one
      // history call per active DM, so a refocus right after a tick must not
      // pay for it twice
      if (Date.now() - lastLiveTick.current < 45_000) return;
      liveTicking.current = true;
      lastLiveTick.current = Date.now();
      try {
        const res = await fetch(`/api/sync?sources=${liveKey}`, { method: "POST" });
        if (res.ok) {
          const json = (await res.json()) as {
            sweeps?: { adapterId: string; error?: string }[];
          };
          const err = json.sweeps?.find((sw) => sw.error);
          // without this a broken token looks like a source with nothing new
          if (err) console.warn(`[${err.adapterId}] live sweep failed:`, err.error);
        }
        await refetch();
      } catch {
        /* transient — the next tick retries */
      } finally {
        liveTicking.current = false;
      }
    };
    void tick(); // pull immediately on open / connect
    const id = setInterval(() => void tick(), 60_000);
    const onVis = () => {
      if (document.visibilityState === "visible") void tick();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [liveKey, refetch]);

  /** Change the cards locally, and make every in-flight read stale. */
  const mutate = useCallback((fn: (d: FeedResponse) => FeedResponse) => {
    feedGen.current++;
    setData((d) => (d ? fn(d) : d));
  }, []);
  /** many cards at once: one copy of the list, one render */
  const patchCards = useCallback(
    (ids: readonly string[], patch: Partial<FeedCard>) => {
      if (!ids.length) return;
      const set = new Set(ids);
      mutate((d) => ({ ...d, cards: d.cards.map((c) => (set.has(c.id) ? { ...c, ...patch } : c)) }));
    },
    [mutate],
  );
  const patchCard = useCallback((id: string, patch: Partial<FeedCard>) => patchCards([id], patch), [patchCards]);

  /** The viewer looked at this version of a card: no longer new, here and on
   * their other devices. Best-effort; a lost write only leaves the dot on. */
  const markSeen = useCallback(
    (id: string, ts: number) => {
      seenMarks.current.set(id, ts);
      patchCard(id, { seenTs: ts });
      void api("/api/seen", { body: { itemId: id, ts } }).catch(() => {});
    },
    [patchCard],
  );

  const syncNow = useCallback(() => {
    // same in-flight guard as syncNowQuiet: without it, a clicked sync plus
    // the visibilitychange wake-up would run two full sweeps at once
    if (syncingRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    fetch("/api/sync", { method: "POST" })
      .then(async (res) => {
        const json = await res.json();
        const swept = (json.sweeps ?? []) as { adapterId: string; ingested: number; updated: number; dismissed?: number; resolved?: number; reopened?: number; error?: string }[];
        const errs = swept.filter((s) => s.error);
        const dismissed = swept.reduce((n, s) => n + (s.dismissed ?? 0), 0);
        const resolved = swept.reduce((n, s) => n + (s.resolved ?? 0), 0);
        const reopened = swept.reduce((n, s) => n + (s.reopened ?? 0), 0);
        const okMsg = swept.length
          ? swept.map((s) => `${s.adapterId}: +${s.ingested}/${s.updated}`).join(" · ") +
            (dismissed ? ` · dismissed ${dismissed} noise notifs` : "") +
            (resolved ? ` · ${resolved} handled elsewhere` : "") +
            (reopened ? ` · ${reopened} back (still in triage)` : "")
          : "no sources connected — using stored items";
        toast(errs.length ? `Sync issues: ${errs.map((e) => e.adapterId).join(", ")}` : "Synced — " + okMsg);
        return refetch();
      })
      .catch(() => toast("Sync failed"))
      .finally(() => {
        syncingRef.current = false;
        setSyncing(false);
      });
  }, [refetch, toast]);

  return { data, cards, meta, loadError, syncing, refetch, syncNow, mutate, patchCard, patchCards, markSeen };
}
