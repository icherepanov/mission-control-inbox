/* Slack send: send an approved reply as the owner (user token,
 * chat:write). Only ever called AFTER the owner approves the drafted
 * text in the review modal, no auto-sends. */

import { WebClient } from "@slack/web-api";
import { isAdapterContext, type AdapterContext } from "@mission-control/core";

export interface SlackSendClientLike {
  chat: {
    postMessage(args: {
      channel: string;
      text: string;
      thread_ts?: string;
    }): Promise<{ ok?: boolean; ts?: string; channel?: string; error?: string }>;
  };
  /** optional: outbound done→read sync (conversations.mark) */
  conversations?: {
    mark(args: { channel: string; ts: string }): Promise<{ ok?: boolean; error?: string }>;
    /** optional: where Slack's read cursor currently sits, so a mark can only
     * ever move it FORWARD — see markConversationRead */
    info?(args: {
      channel: string;
    }): Promise<{ ok?: boolean; channel?: { last_read?: string } }>;
  };
}

export interface SlackSendResult {
  ok: boolean;
  ts?: string;
  channel?: string;
  error?: string;
}

/** item ids look like "slack:<channelId>|<threadTs>" for threads and
 * "slack:<channelId>|chan:<windowStart>" for DM windows (no thread). */
export function parseSlackItemId(itemId: string): { channel: string; threadTs?: string } | null {
  const m = itemId.match(/^slack:([^|]+)\|(.+)$/);
  if (!m) return null;
  const [, channel, root] = m;
  return root.startsWith("chan") ? { channel } : { channel, threadTs: root };
}

/**
 * Outbound half of two-way sync: handling a card in the app marks the Slack
 * conversation read up to the card's newest message.
 *
 * MONOTONIC, and that is the whole point. `conversations.mark` does not "mark
 * read": it SETS the read cursor to the ts you give it, in either direction. An
 * unguarded Done would drag Slack's cursor BACKWARDS whenever Slack is already
 * further along, and every message after that point would light up unread again.
 *
 * It is the same cursor the sweep reads as `last_read` for inbound resolution,
 * so after a backwards move the app would see an older last_read than the card
 * and treat the conversation as untouched.
 *
 * Needs the conversation *:write scopes — fails soft ("missing_scope") until the
 * workspace app is reinstalled with them.
 */
export async function markConversationRead(
  clientOrCtx: SlackSendClientLike | AdapterContext,
  channel: string,
  tsMs: number,
): Promise<{ ok: boolean; error?: string; skipped?: boolean }> {
  const client: SlackSendClientLike = isAdapterContext(clientOrCtx)
    ? new WebClient(clientOrCtx.credentials.userToken)
    : clientOrCtx;
  if (!client.conversations?.mark) return { ok: false, error: "client lacks conversations.mark" };
  const ts = (tsMs / 1000).toFixed(6);
  try {
    /* Where is the cursor now? If Slack has already read past this card, marking
     * would rewind it. Best-effort: when info is unavailable (no scope, an
     * older client, a transient failure) fall through and mark rather than
     * silently do nothing. */
    if (client.conversations.info) {
      try {
        const info = await client.conversations.info({ channel });
        const lastRead = parseFloat(info.channel?.last_read ?? "");
        if (Number.isFinite(lastRead) && lastRead >= parseFloat(ts)) {
          return { ok: true, skipped: true };
        }
      } catch {
        /* fall through and mark */
      }
    }
    const res = await client.conversations.mark({ channel, ts });
    if (!res.ok) return { ok: false, error: res.error ?? "mark failed" };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function sendSlackMessage(
  clientOrCtx: SlackSendClientLike | AdapterContext,
  args: { channel: string; text: string; threadTs?: string },
): Promise<SlackSendResult> {
  if (!args.text.trim()) return { ok: false, error: "Empty message" };
  const client: SlackSendClientLike = isAdapterContext(clientOrCtx)
    ? new WebClient(clientOrCtx.credentials.userToken)
    : clientOrCtx;
  try {
    const res = await client.chat.postMessage({
      channel: args.channel,
      text: args.text,
      ...(args.threadTs ? { thread_ts: args.threadTs } : {}),
    });
    if (!res.ok) return { ok: false, error: res.error ?? "slack send failed" };
    return { ok: true, ts: res.ts, channel: res.channel };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
