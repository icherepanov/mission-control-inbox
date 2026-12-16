/* Slack SourceAdapter. User-token sweep:
 *   (a) search.messages "<@OWNER_ID>" for mentions within lookbackDays,
 *       plus a little surrounding context so a reply is readable
 *   (b) search.messages "is:dm after:<day>" to find WHICH DMs and group DMs
 *       moved, then conversations.history on those for the full exchange
 * Both lanes normalize into NormalizedSlackMsg and flow through
 * groupSlackMessages() — grouping enforces >=1 non-owner message per item. */

import { WebClient } from "@slack/web-api";
import type {
  AdapterContext,
  CanonicalItem,
  PollResult,
  SelfActivity,
  SourceAdapter, HandledExternally, OpenCardRef } from "@mission-control/core";
import type { SlackClientLike, SweepDeps } from "./client";
import { CursorSchema, LINK_CURSOR_V, type SlackCursor } from "./cursor";
import { SLACK_REQUEST_TIMEOUT_MS } from "./limits";
import { tsToMs } from "./normalize";
import { detectSlackSelfActivity } from "./self-activity";
import { sweep } from "./sweep";

export type { SlackClientLike } from "./client";
export { detectSlackSelfActivity } from "./self-activity";

/* ============================================================
 * Factories
 * ============================================================ */

export interface SlackSourceOpts {
  /** display names already known from an earlier sweep (slack id -> name) */
  nameSeed?: Record<string, string>;
  /** handed every name resolved during the sweep so the caller can persist
   * them; the adapter itself stays free of any database dependency */
  onNamesLearned?: (names: Record<string, string>) => void;
}

export function createSlackSourceWithClient(
  client: SlackClientLike,
  ctx: AdapterContext,
  opts: SlackSourceOpts = {},
): SourceAdapter {
  const ownerSlackId = ctx.config.owner.slackUserId;
  if (!ownerSlackId) {
    throw new Error("slack adapter requires ctx.config.owner.slackUserId");
  }
  // Display names change almost never, but the client sweeps Slack every
  // minute while the app is open. The adapter instance is rebuilt per request
  // (buildSources runs per sync), so this Map alone would re-fetch every
  // author every sweep — the caller seeds it from storage and gets the
  // resolved names back to persist.
  const userNames = new Map<string, Promise<string>>();
  for (const [id, name] of Object.entries(opts.nameSeed ?? {})) {
    if (id && name) userNames.set(id, Promise.resolve(name));
  }
  const nameFailedAt = new Map<string, number>();
  const deps: SweepDeps = { client, ctx, ownerSlackId, userNames, nameFailedAt };

  /** hand the caller everything resolved so far (seed included, so one row
   * holds the whole map) */
  async function reportNames(): Promise<void> {
    if (!opts.onNamesLearned) return;
    const resolved: Record<string, string> = {};
    await Promise.all(
      [...userNames.entries()].map(async ([id, p]) => {
        try {
          const name = await p;
          if (name && name !== id) resolved[id] = name;
        } catch {
          /* a failed lookup is not worth remembering */
        }
      }),
    );
    if (Object.keys(resolved).length) opts.onNamesLearned(resolved);
  }

  return {
    id: "slack",

    async *backfill(since: Date): AsyncIterable<CanonicalItem> {
      // no dmSeen: a catch-up reads every conversation in the window
      const { items } = await sweep(deps, since.getTime());
      for (const item of items) yield item;
    },

    /* cursor = JSON {"lastSweep": epoch_ms}. Each poll re-sweeps the full
     * lookback window (grouping needs whole-conversation context; upstream
     * dedupes by item id + contentHash), so lastSweep is bookkeeping, not a
     * fetch boundary. */
    async poll(cursor: string | null): Promise<PollResult> {
      let prev: SlackCursor = {};
      if (cursor) {
        try {
          prev = CursorSchema.parse(JSON.parse(cursor));
        } catch {
          // tolerate malformed cursors — a sweep is always full-window
        }
      }
      const now = Date.now();
      const sinceMs = now - ctx.config.slack.lookbackDays * 86_400_000;
      // one full pass when the cursor is from an older generation, so the
      // conversations already in the queue are re-read too (see LINK_CURSOR_V)
      const relink = prev.linkV !== LINK_CURSOR_V;
      const { items, readMarks, dmSeen, teamHost, warnings } = await sweep(deps, sinceMs, {
        dmSeen: relink ? {} : prev.dmSeen ?? {},
        ...(prev.teamHost ? { teamHost: prev.teamHost } : {}),
      });
      await reportNames();
      return {
        items,
        cursor: JSON.stringify({
          lastSweep: now,
          dmSeen,
          linkV: LINK_CURSOR_V,
          ...(teamHost ? { teamHost } : {}),
        }),
        ...(readMarks.length ? { readMarks } : {}),
        ...(warnings.length ? { warnings } : {}),
      };
    },

    detectSelfActivity(event: unknown): SelfActivity | null {
      return detectSlackSelfActivity(event, ownerSlackId);
    },

    /** Inbound read-sync for EVERY open card, not only the conversations this
     * sweep happened to touch. The sweep's own readMarks cover channels with
     * activity inside the lookback window; a mention in #general from last
     * week has none, so the sweep never asks for its cursor. Here the cards
     * themselves name the conversations, oldest cards first, capped per pass
     * (Tier-3 rate limit); the rest wait for the next tick.
     *
     * A THREAD has its own read cursor, and the channel's says nothing about
     * it. Replies never move the channel cursor, and a glance at a busy channel
     * moves it past every thread in it, so judging threads by the channel would
     * close thread mentions that Slack itself still shows as unread. The
     * thread's cursor rides on its parent in conversations.replies.
     *
     * A card on Wait is never closed by a read: the person already looked and
     * chose to come back to it. */
    async checkHandled(open: OpenCardRef[]): Promise<HandledExternally[]> {
      if (!client.conversations.info || !open.length) return [];
      const now = Date.now();
      const cards = open
        .filter((c) => !(c.snoozedUntil && c.snoozedUntil > now))
        .sort((a, b) => a.ts - b.ts);
      let calls = 0;
      const channelRead = new Map<string, number | null>();
      const readChannel = async (channel: string): Promise<number | null> => {
        if (channelRead.has(channel)) return channelRead.get(channel)!;
        let v: number | null = null;
        try {
          calls++;
          const info = await client.conversations.info!({ channel });
          const raw = info.channel?.last_read;
          if (raw && parseFloat(raw) > 0) v = tsToMs(raw);
        } catch {
          v = null; // cannot tell for this conversation — leave its cards alone
        }
        channelRead.set(channel, v);
        return v;
      };
      const out: HandledExternally[] = [];
      for (const c of cards) {
        if (calls >= CHECK_HANDLED_CAP) break;
        const [channel, root] = c.id.replace(/^slack:/, "").split("|");
        if (!channel || !root) continue;
        let lastRead: number | null;
        let byThread = false;
        if (root.startsWith("chan:")) {
          // a DM window: top-level messages, which the channel cursor covers
          lastRead = await readChannel(channel);
        } else {
          const thread = await readThread(channel, root, () => calls++);
          if (thread === "unknown") continue;
          byThread = thread !== "none";
          lastRead = thread === "none" ? await readChannel(channel) : thread;
        }
        if (lastRead && c.ts <= lastRead) {
          out.push({ id: c.id, evidence: byThread ? "thread read in Slack" : "conversation read in Slack" });
        }
      }
      return out;
    },
  };

  /** A thread's own read cursor. "none" = the root has no replies (a plain
   * channel message: the channel cursor is the right one); "unknown" = there
   * is a thread but Slack gave no cursor for it (not subscribed, the call
   * failed) — nothing can be concluded, so the card stays. */
  async function readThread(
    channel: string,
    root: string,
    count: () => void,
  ): Promise<number | "none" | "unknown"> {
    // a client without thread reads (test fakes; the real WebClient has it)
    // judges by the channel
    if (!client.conversations.replies) return "none";
    try {
      count();
      const res = await client.conversations.replies({ channel, ts: root, limit: 1 });
      const parent = (res.messages?.[0] ?? {}) as { reply_count?: number; last_read?: string };
      if (!parent.reply_count) return "none";
      if (parent.last_read && parseFloat(parent.last_read) > 0) return tsToMs(parent.last_read);
      return "unknown";
    } catch {
      return "unknown";
    }
  }
}

/** Slack calls (conversations.info + conversations.replies) one checkHandled
 * pass may spend (Tier 3 = 50/min; the sweep's own readMarks spend up to
 * READ_MARK_CAP alongside). */
const CHECK_HANDLED_CAP = 20;

export function createSlackSource(ctx: AdapterContext, opts: SlackSourceOpts = {}): SourceAdapter {
  const token = ctx.credentials.userToken;
  if (!token) {
    throw new Error("slack adapter requires ctx.credentials.userToken");
  }
  // timeout: a sweep makes up to ~200 sequential Web API calls inside a 300s
  // cron, so one hung request must not consume the whole invocation.
  // The SDK's own retry policy still covers 429s.
  return createSlackSourceWithClient(
    new WebClient(token, { timeout: SLACK_REQUEST_TIMEOUT_MS }),
    ctx,
    opts,
  );
}
