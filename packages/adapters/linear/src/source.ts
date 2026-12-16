/* ============================================================
 * The Linear source adapter: polls the sweep, reports what the
 * person handled in Linear, and archives a card's notifications.
 * Issue edits live in write-back.ts, with the write rules.
 * ============================================================ */

import type {
  AdapterContext,
  CanonicalItem,
  PollResult,
  SelfActivity,
  SourceAdapter, HandledExternally, OpenCardRef } from "@mission-control/core";
import { createResolvedLinearClient } from "./resolved-client";
import { detectLinearSelfActivity, ownerLinearEmail, toMs, DAY_MS } from "./client";
import { archiveNotifications } from "./write-back";
import type { LinearClientLike, LinearNotificationNode } from "./types";
import { sweep } from "./sweep";

export {
  classifyNotification,
  describeNotifType,
  namesHandle,
} from "./notification-rules";
export type { SweepInboxStats } from "./sweep";

function parseCursor(cursor: string | null): number | null {
  if (!cursor) return null;
  try {
    const parsed: unknown = JSON.parse(cursor);
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as { lastSweep?: unknown }).lastSweep === "number"
    ) {
      return (parsed as { lastSweep: number }).lastSweep;
    }
  } catch {
    /* malformed cursor -> treat as cold start */
  }
  return null;
}

/* ------------------------------------------------------------
 * the source adapter (self-activity detection from webhook payloads is
 * detectLinearSelfActivity in client.ts)
 * ---------------------------------------------------------- */

export function createLinearSourceWithClient(
  client: LinearClientLike,
  ctx: AdapterContext,
): SourceAdapter {
  const lookbackMs = ctx.config.linear.lookbackDays * DAY_MS;

  return {
    id: "linear",

    async poll(cursor: string | null): Promise<PollResult> {
      parseCursor(cursor); // tolerate/validate the cursor; lanes re-sweep the full window
      const windowStart = new Date(Date.now() - lookbackMs);
      const { items, dismissed, cleared, inbox, reconcile, inboxUnread } = await sweep(client, ctx, windowStart);
      if (inbox.stranded > 0) {
        // the either/or invariant broke: a notification is unread in Linear and
        // invisible here. Loud, because that is the failure mode this design exists
        // to prevent, but non-fatal: the rest of the sweep is still good.
        console.warn(
          `[linear] ${inbox.stranded} notification(s) neither surfaced nor cleaned — check classifyNotification`,
        );
      }
      return {
        items,
        cursor: JSON.stringify({ lastSweep: Date.now() }),
        ...(dismissed ? { dismissed } : {}),
        ...(cleared.length ? { cleared } : {}),
        inbox,
        ...(reconcile ? { reconcile } : {}),
        ...(inboxUnread.length ? { inboxUnread } : {}),
      };
    },

    /* The drain: a notification whose card is already closed here must not sit
     * unread in Linear. Cards close by more roads than Done (routed in Linear,
     * groomed to Backlog, read in the source, cleared by the judge), and only
     * Done archives on its own, so the rest would pile up unread. Archive, like
     * Done does; recoverable under Archive there. */
    async drainInbox(ids: string[]): Promise<number> {
      if (!ids.length || ctx.autoClear?.linear !== true) return 0;
      const res = await archiveNotifications(client, ids);
      return res.archived + res.readOnly;
    },

    async *backfill(since: Date): AsyncIterable<CanonicalItem> {
      const { items } = await sweep(client, ctx, since);
      for (const item of items) yield item;
    },

    detectSelfActivity(event: unknown): SelfActivity | null {
      return detectLinearSelfActivity(event, ownerLinearEmail(ctx));
    },

    /** Inbound read-sync by id. A card carries the notification ids behind it;
     * when EVERY one of them is read in Linear, the person dealt with it there
     * and the card is done here. Only their read counts: a readAt inside the
     * first minutes of the card's life may be an app's ack of a notification
     * it just turned into a card, and is ignored. A notification Linear no
     * longer returns at all is treated as handled (archived when its issue
     * closed), but only when the same query proved it can find ids at all, so
     * a failing filter can never empty the feed. */
    async checkHandled(open: OpenCardRef[]): Promise<HandledExternally[]> {
      // Only the kinds that exist BECAUSE of a notification. An issue assigned
      // to the person (issue_mine) or sitting in triage (issue_triage) is a
      // card for the work itself: reading its notification settles nothing.
      const withIds = open
        .filter((c) => c.kind === "issue_watch" || c.kind === "notification")
        .map((c) => ({
          card: c,
          ids: Array.isArray(c.sourceMeta.notificationIds)
            ? (c.sourceMeta.notificationIds as unknown[]).filter((x): x is string => typeof x === "string")
            : [],
        }))
        .filter((x) => x.ids.length > 0);
      if (!withIds.length) return [];
      const wanted = [...new Set(withIds.flatMap((x) => x.ids))];
      const seen = new Map<string, LinearNotificationNode>();
      /* ids whose query page ANSWERED. "Gone from Linear" may only be
       * concluded for an id Linear was actually asked about and did not
       * return, never for one whose page failed (a timeout late in a long
       * sweep aborts the later pages). Without this, a partial failure reads
       * as "archived" and closes open cards with a false reason. */
      const answered = new Set<string>();
      for (let i = 0; i < wanted.length; i += 100) {
        const chunk = wanted.slice(i, i + 100);
        try {
          const conn = await client.notifications({ first: 100, filter: { id: { in: chunk } } });
          for (const n of conn.nodes) seen.set(n.id, n);
          for (const id of chunk) answered.add(id);
        } catch {
          // best effort: a failed page checks nothing this sweep
        }
      }
      if (seen.size === 0) return []; // filter unsupported or all failed: proves nothing
      const out: HandledExternally[] = [];
      const now = Date.now();
      for (const { card, ids } of withIds) {
        /* Linear drops a SNOOZED notification from its listing entirely, so it
         * reads exactly like an archived one. Wait on a card here snoozes its
         * notification there, so for a waiting card absence is our own
         * footprint, not the person's decision. The grace covers Linear waking
         * the notification a little after we do. */
        const waiting = !!card.snoozedUntil && card.snoozedUntil + SNOOZE_WAKE_GRACE_MS > now;
        let allRead = true;
        let gone = 0;
        for (const id of ids) {
          const n = seen.get(id);
          if (!n) {
            if (!answered.has(id) || waiting) {
              allRead = false; // unknown, not gone
              break;
            }
            gone++;
            continue;
          }
          const readMs = n.readAt ? toMs(n.readAt) : 0;
          if (!readMs || readMs < card.createdAt + OWN_ACK_WINDOW_MS) {
            allRead = false;
            break;
          }
        }
        if (!allRead) continue;
        out.push({
          id: card.id,
          evidence:
            gone === ids.length
              ? "notification no longer in Linear (archived there)"
              : "notification read in Linear",
        });
      }
      return out;
    },
  };
}

/** A readAt this close to the card's creation may be an app's ack, not the
 * person reading: see checkHandled. */
const OWN_ACK_WINDOW_MS = 3 * 60_000;

/** How long after a wait ends a missing notification still counts as
 * "snoozed there, not archived": Linear wakes its snooze on its own clock. */
const SNOOZE_WAKE_GRACE_MS = 15 * 60_000;

export function createLinearSource(ctx: AdapterContext): SourceAdapter {
  /* The client is built on FIRST USE, not here.
   *
   * Its 60s abort budget starts the moment it is constructed, and buildSources
   * builds every adapter up front while the sweep runs them one after another.
   * Linear goes third: built here, a slow Gmail and Slack pass would spend part
   * of a budget meant for Linear's own queries, and the sweep could die on a
   * timer that began before its first request. Gmail defers for
   * the same reason (credentials surface at poll(), not at construction).
   *
   * resolved client: 3 flat queries + 1 batched comments query per sweep instead
   * of an N+1 lazy-relation avalanche (see resolved-client.ts). */
  let inner: SourceAdapter | null = null;
  const get = (): SourceAdapter =>
    (inner ??= createLinearSourceWithClient(createResolvedLinearClient(ctx), ctx));

  return {
    id: "linear",
    poll: async (cursor) => get().poll(cursor),
    backfill: async function* (since) {
      yield* get().backfill(since);
    },
    detectSelfActivity: (event) => get().detectSelfActivity(event),
    checkHandled: async (open) => (await get().checkHandled?.(open)) ?? [],
    drainInbox: async (ids) => (await get().drainInbox?.(ids)) ?? 0,
  };
}
