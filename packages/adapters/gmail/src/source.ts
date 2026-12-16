import { z } from "zod";
import type { gmail_v1 } from "@googleapis/gmail";
import {
  SelfActivitySchema,
  lower,
  type AdapterContext,
  type CanonicalItem,
  type PollResult,
  type SelfActivity,
  type SourceAdapter,
} from "@mission-control/core";
import { createOAuthGmailClient, type GmailClient } from "./client";
import { isNotFound, normalizeError } from "./errors";
import { mapGmailThread } from "./map";

const FULL_SWEEP_QUERY = "in:inbox is:unread";
const PAGE_SIZE = 50;
const MAX_SWEEP_PAGES = 4;
const MAX_HISTORY_PAGES = 10;
/** history.list defaults to ~100 records/page; asking for the max means a
 * realistic burst fits inside MAX_HISTORY_PAGES instead of truncating */
const HISTORY_PAGE_SIZE = 500;
/** How often to re-anchor on a full sweep even when the history cursor still
 * looks valid (see poll). */
const FULL_RESYNC_MS = 24 * 60 * 60 * 1000;
const MAX_BACKFILL_PAGES = 20;
const METADATA_HEADERS = ["Subject", "From", "Date"];

/* ============================================================
 * Cursor: JSON string {"historyId":"123","lastSweep":1710000000000}
 * ============================================================ */

interface GmailCursor {
  historyId?: string;
  lastSweep?: number;
  /** which generation of the thread-link work this cursor has been through;
   * see LINK_CURSOR_V */
  linkV?: number;
}

/** Bumping this forces ONE full sweep, then incremental sync resumes.
 *
 * Incremental sync only returns threads that CHANGED since the last historyId,
 * so a thread nobody has touched is never re-mapped. Bump it when the link
 * format changes, or threads already in the queue keep the old link. */
const LINK_CURSOR_V = 2;

export function parseCursor(cursor: string | null): GmailCursor {
  if (!cursor) return {};
  try {
    const parsed: unknown = JSON.parse(cursor);
    if (typeof parsed !== "object" || parsed === null) return {};
    const c = parsed as { historyId?: unknown; lastSweep?: unknown; linkV?: unknown };
    return {
      ...(typeof c.historyId === "string" && c.historyId ? { historyId: c.historyId } : {}),
      ...(typeof c.lastSweep === "number" ? { lastSweep: c.lastSweep } : {}),
      ...(typeof c.linkV === "number" ? { linkV: c.linkV } : {}),
    };
  } catch {
    return {};
  }
}

function serializeCursor(c: GmailCursor): string {
  return JSON.stringify({
    ...(c.historyId ? { historyId: c.historyId } : {}),
    lastSweep: c.lastSweep ?? Date.now(),
    linkV: LINK_CURSOR_V,
  });
}

/* ============================================================
 * Self-activity: owner sent a message in the thread -> resolve card
 * ============================================================ */

const SelfEventSchema = z.object({
  threadId: z.string().min(1),
  fromEmail: z.string().min(1),
  ts: z.number().optional(),
});

export function detectGmailSelfActivity(
  event: unknown,
  ownerEmail: string,
): SelfActivity | null {
  const parsed = SelfEventSchema.safeParse(event);
  if (!parsed.success) return null;
  const { threadId, fromEmail, ts } = parsed.data;
  if (lower(fromEmail) !== lower(ownerEmail)) return null;
  return SelfActivitySchema.parse({
    itemId: `gmail:${threadId}`,
    evidence: "owner replied in thread",
    ts: ts ?? Date.now(),
  });
}

/* ============================================================
 * Adapter factory (DI-friendly: inject any GmailClient)
 * ============================================================ */

export function createGmailSourceWithClient(
  gmail: GmailClient,
  ctx: AdapterContext,
): SourceAdapter {
  async function fetchThreadMetadata(id: string): Promise<gmail_v1.Schema$Thread> {
    const res = await gmail.users.threads.get({
      userId: "me",
      id,
      format: "metadata",
      metadataHeaders: METADATA_HEADERS,
    });
    return res.data;
  }

  /** Thread ids in the unread inbox carrying a calendar attachment. One
   * ids-only search per poll, so the card can offer invite triage without
   * guessing from the subject line — Google writes that in the ORGANIZER's
   * language and Outlook writes no prefix at all. Best-effort: on failure the
   * flag is simply absent, never a failed sweep. */
  async function listIcsThreadIds(): Promise<Set<string>> {
    const out = new Set<string>();
    try {
      const res = (
        await gmail.users.threads.list({
          userId: "me",
          q: `${FULL_SWEEP_QUERY} filename:ics`,
          maxResults: PAGE_SIZE,
        })
      ).data;
      for (const t of res.threads ?? []) {
        if (t.id) out.add(t.id);
      }
    } catch {
      /* ignore */
    }
    return out;
  }

  /** resolved once per poll, on first use — a poll that maps nothing (the
   * common incremental case) pays for no extra search */
  let icsIds: Set<string> | null = null;

  /** thread fetches per batch. Sequential, a 200-thread full sweep takes
   * minutes of wall clock; 3 stays safely under Gmail's ~25 metadata-gets/s
   * quota — a 429 would throw out of poll() and skip the cursor save. */
  const FETCH_CONCURRENCY = 3;

  async function mapThreads(threadIds: Iterable<string>): Promise<CanonicalItem[]> {
    const ids = [...threadIds];
    if (!ids.length) return [];
    if (!icsIds) icsIds = await listIcsThreadIds();
    const items: CanonicalItem[] = [];
    for (let i = 0; i < ids.length; i += FETCH_CONCURRENCY) {
      const chunk = ids.slice(i, i + FETCH_CONCURRENCY);
      /* allSettled, not fire-and-rethrow: when one fetch fails, its siblings
       * must still be awaited or their rejections land unhandled. Input order
       * is preserved — items follow chunk order. */
      const settled = await Promise.allSettled(chunk.map((id) => fetchThreadMetadata(id)));
      for (let j = 0; j < settled.length; j++) {
        const r = settled[j]!;
        if (r.status === "rejected") {
          // A thread can vanish between being listed (or recorded in history)
          // and being fetched: deleted, or access lost. Unguarded, that single
          // 404 would leave poll() with no cursor saved, and the whole Gmail
          // sync would stall on the same dead id.
          // 404 only — a real failure (auth, quota, 5xx) must still surface.
          if (isNotFound(r.reason)) continue;
          throw r.reason;
        }
        const item = mapGmailThread(r.value, ctx, { hasIcs: icsIds.has(chunk[j]!) });
        if (item) items.push(item);
      }
    }
    return items;
  }

  /** id-only listing of currently-unread inbox threads. `complete` is
   * false when the pagination cap was hit (snapshot then unusable for
   * external-read reconciliation). */
  async function listUnreadThreadIds(): Promise<{ ids: string[]; complete: boolean }> {
    const ids: string[] = [];
    const seen = new Set<string>();
    let pageToken: string | undefined;
    let pages = 0;
    do {
      const res = (
        await gmail.users.threads.list({
          userId: "me",
          q: FULL_SWEEP_QUERY,
          maxResults: PAGE_SIZE,
          ...(pageToken ? { pageToken } : {}),
        })
      ).data;
      for (const t of res.threads ?? []) {
        if (t.id && !seen.has(t.id)) {
          seen.add(t.id);
          ids.push(t.id);
        }
      }
      pageToken = res.nextPageToken ?? undefined;
      pages++;
    } while (pageToken && pages < MAX_SWEEP_PAGES);
    return { ids, complete: !pageToken };
  }

  /** reconcile payload: threads read in Gmail vanish from the unread set,
   * so their open cards auto-resolve as handled-elsewhere. */
  function reconcileFrom(snapshot: { ids: string[]; complete: boolean }) {
    return snapshot.complete
      ? { reconcile: { kinds: ["thread"], presentIds: snapshot.ids.map((id) => `gmail:${id}`) } }
      : {};
  }

  /** full sweep: page unread inbox threads, cap MAX_SWEEP_PAGES x PAGE_SIZE */
  async function fullSweep(): Promise<PollResult> {
    // Watermark FIRST. Read after the sweep, the cursor would cover mail that
    // arrived while we were listing and mapping, without those threads being
    // in the item set, and the next incremental poll would start past them.
    // Snapshotting first can only re-deliver, never skip.
    const profile = (await gmail.users.getProfile({ userId: "me" })).data;
    const snapshot = await listUnreadThreadIds();
    const items = await mapThreads(snapshot.ids);
    return {
      items,
      cursor: serializeCursor({
        ...(profile.historyId ? { historyId: profile.historyId } : {}),
        lastSweep: Date.now(),
      }),
      ...reconcileFrom(snapshot),
    };
  }

  /** incremental sync via history.list; null = historyId expired (404), fall back */
  async function incremental(cursor: GmailCursor): Promise<PollResult | null> {
    const changed = new Set<string>();
    let newHistoryId = cursor.historyId!;
    /** the mailbox's CURRENT history id, echoed on every page — only safe to
     * adopt once the history is fully drained */
    let mailboxHistoryId: string | undefined;
    /** the last history RECORD actually read, used to resume mid-backlog */
    let lastRecordId: string | undefined;
    let pageToken: string | undefined;
    let pages = 0;
    try {
      do {
        const res = (
          await gmail.users.history.list({
            userId: "me",
            startHistoryId: cursor.historyId!,
            historyTypes: ["messageAdded", "labelAdded", "labelRemoved"],
            maxResults: HISTORY_PAGE_SIZE,
            ...(pageToken ? { pageToken } : {}),
          })
        ).data;
        if (res.historyId) mailboxHistoryId = res.historyId;
        for (const h of res.history ?? []) {
          if (h.id) lastRecordId = h.id;
          const touched = [
            ...(h.messagesAdded ?? []).map((x) => x.message),
            ...(h.labelsAdded ?? []).map((x) => x.message),
            ...(h.labelsRemoved ?? []).map((x) => x.message),
            ...(h.messages ?? []),
          ];
          for (const m of touched) {
            if (m?.threadId) changed.add(m.threadId);
          }
        }
        pageToken = res.nextPageToken ?? undefined;
        pages++;
      } while (pageToken && pages < MAX_HISTORY_PAGES);
    } catch (err) {
      if (isNotFound(err)) return null; // historyId expired -> full sweep
      throw err;
    }

    // A truncated walk must NOT adopt the mailbox's current history id: that
    // jumps the cursor to "now" and permanently drops every change on the
    // pages we never read. Resume from the last record actually processed
    // instead, so repeated polls drain the backlog.
    if (pageToken) {
      if (!lastRecordId) return null; // read nothing usable -> full sweep
      newHistoryId = lastRecordId;
    } else if (mailboxHistoryId) {
      newHistoryId = mailboxHistoryId;
    }

    // reconciliation snapshot: cheap id-only listing of what is STILL
    // unread, so cards for threads read in Gmail auto-resolve. Best-effort —
    // omitted (not failed) if the listing errors.
    const snapshot: { ids: string[]; complete: boolean } | null =
      await listUnreadThreadIds().catch(() => null);

    return {
      items: await mapThreads(changed),
      cursor: serializeCursor({
        historyId: newHistoryId,
        lastSweep: cursor.lastSweep ?? Date.now(),
      }),
      ...(snapshot ? reconcileFrom(snapshot) : {}),
    };
  }

  return {
    id: "gmail",

    async poll(cursor: string | null): Promise<PollResult> {
      try {
        const parsed = parseCursor(cursor);
        icsIds = null; // re-resolved per poll
        // Incremental sync can drift (a truncated history walk, a burst that
        // outran the record window), so re-anchor on a full sweep
        // periodically. A full sweep only ever re-delivers, never skips, so
        // this is a safe self-heal.
        const staleAnchor =
          parsed.lastSweep !== undefined && Date.now() - parsed.lastSweep > FULL_RESYNC_MS;
        // and one full sweep after a link-format change: incremental sync
        // cannot deliver a thread nobody touched (see LINK_CURSOR_V)
        const relink = parsed.linkV !== LINK_CURSOR_V;
        if (parsed.historyId && !staleAnchor && !relink) {
          const inc = await incremental(parsed);
          if (inc) return inc;
        }
        return await fullSweep();
      } catch (err) {
        normalizeError(err);
      }
    },

    async *backfill(since: Date): AsyncIterable<CanonicalItem> {
      const days = Math.max(1, Math.ceil((Date.now() - since.getTime()) / 86_400_000));
      const q = `in:inbox newer_than:${days}d`;
      try {
        let pageToken: string | undefined;
        let pages = 0;
        const seen = new Set<string>();
        do {
          const res = (
            await gmail.users.threads.list({
              userId: "me",
              q,
              maxResults: PAGE_SIZE,
              ...(pageToken ? { pageToken } : {}),
            })
          ).data;
          for (const t of res.threads ?? []) {
            if (!t.id || seen.has(t.id)) continue;
            seen.add(t.id);
            let thread: gmail_v1.Schema$Thread;
            try {
              thread = await fetchThreadMetadata(t.id);
            } catch (err) {
              if (isNotFound(err)) continue; // vanished mid-backfill
              throw err;
            }
            const item = mapGmailThread(thread, ctx);
            if (item) yield item;
          }
          pageToken = res.nextPageToken ?? undefined;
          pages++;
        } while (pageToken && pages < MAX_BACKFILL_PAGES);
      } catch (err) {
        normalizeError(err);
      }
    },

    detectSelfActivity(event: unknown): SelfActivity | null {
      return detectGmailSelfActivity(event, ctx.config.owner.email);
    },
  };
}

/** Production factory: builds the OAuth2 googleapis client from
 * ctx.credentials { clientId, clientSecret, refreshToken, accessToken? }.
 * Client creation is lazy so missing credentials surface as
 * AdapterAuthError from poll()/backfill(), not from the factory. */
export function createGmailSource(ctx: AdapterContext): SourceAdapter {
  let inner: SourceAdapter | null = null;
  const get = (): SourceAdapter =>
    (inner ??= createGmailSourceWithClient(createOAuthGmailClient(ctx), ctx));

  return {
    id: "gmail",
    poll: async (cursor) => get().poll(cursor),
    backfill: async function* (since) {
      yield* get().backfill(since);
    },
    detectSelfActivity: (event) => detectGmailSelfActivity(event, ctx.config.owner.email),
  };
}
