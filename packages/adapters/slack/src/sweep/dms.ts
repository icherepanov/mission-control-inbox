import type { SlackClientLike } from "../client";
import type { NormalizedSlackMsg } from "../grouping";
import { CONVERSATION_LIST_PAGES, DM_FALLBACK_CAP, DM_HISTORY_CAP, DM_SEARCH_PAGES } from "../limits";
import { messageText } from "../message-text";
import { fileRefs, isHumanSubtype, tsToMs } from "../normalize";
import type { SweepState } from "./state";

/* (b) DMs and group DMs.
 *
 * WHICH conversations have new messages is the hard part: conversations.list
 * has no "last message" field, and its `updated` is the timestamp of the last
 * SETTINGS change (a rename, a topic edit). Filtering DMs on `updated` looks
 * right and hides almost every active conversation.
 *
 * Slack search does know. `is:dm after:<day>` returns exactly the DM and
 * group-DM messages from the window, in one call, and only those
 * conversations then get a history call for the surrounding exchange (and for
 * the files, which search matches carry only partially). So the cost scales
 * with how many people actually wrote, not with how many DMs exist. */
export async function searchDms(s: SweepState): Promise<void> {
  const { client, afterDay, sinceMs, dmChannels } = s;
  for (let page = 1; page <= DM_SEARCH_PAGES; page++) {
    try {
      const res = await client.search.messages({
        query: `is:dm after:${afterDay}`,
        count: 100,
        page,
        sort: "timestamp",
        sort_dir: "desc",
      });
      const matches = res.messages?.matches ?? [];
      for (const m of matches) {
        const ch = m.channel;
        if (!m.ts || !ch?.id) continue;
        // no `user` means an app wrote it (Slackbot, a GitHub notification):
        // this lane is for messages from PEOPLE
        if (!m.user) continue;
        const tsMs = tsToMs(m.ts);
        if (tsMs < sinceMs) continue;
        const type: NormalizedSlackMsg["channelType"] =
          ch.is_mpim || m.is_mpim ? "mpim" : "im";
        const prev = dmChannels.get(ch.id);
        if (!prev || tsMs > prev.newestMs) dmChannels.set(ch.id, { type, newestMs: tsMs });
      }
      const paging = res.messages?.paging;
      if (!paging || !paging.pages || page >= paging.pages) break;
    } catch (err) {
      s.dmSearchFailed = true;
      s.lastErr = err;
      console.warn(
        `[slack] DM search page ${page} failed:`,
        err instanceof Error ? err.message : err,
      );
      break;
    }
  }
}

/* Fallback when search is unavailable (scope revoked, Slack search down):
 * walk the conversation list and read histories directly — bounded, because
 * a busy account has hundreds of DMs and the sweep has a 300s budget and a
 * rate limit. Newest-first is impossible without a recency field, so this is
 * a best effort, not a replacement. */
export async function listDmsFallback(s: SweepState): Promise<void> {
  const { client, dmChannels, dmSearchFailed } = s;
  if (dmSearchFailed && dmChannels.size === 0) {
    let listCursor: string | undefined;
    const conversations: NonNullable<
      Awaited<ReturnType<SlackClientLike["conversations"]["list"]>>["channels"]
    > = [];
    for (let page = 0; page < CONVERSATION_LIST_PAGES; page++) {
      try {
        const list = await client.conversations.list({
          types: "im,mpim",
          limit: 200,
          exclude_archived: true,
          ...(listCursor ? { cursor: listCursor } : {}),
        });
        conversations.push(...(list.channels ?? []));
        listCursor = list.response_metadata?.next_cursor || undefined;
        if (!listCursor) break;
      } catch (err) {
        // Guarded: a throw here would escape sweep() and discard the mentions
        // already fetched.
        s.listFailed = true;
        s.lastErr = err;
        console.warn(
          `[slack] conversations.list page ${page + 1} failed:`,
          err instanceof Error ? err.message : err,
        );
        break;
      }
    }
    for (const ch of conversations.slice(0, DM_FALLBACK_CAP)) {
      if (!ch.id || dmChannels.has(ch.id)) continue;
      dmChannels.set(ch.id, { type: ch.is_mpim ? "mpim" : "im", newestMs: 0 });
    }
  }
}

/** (b), continued: read the history of each DM that moved since the last
 * sweep into the pool. Returns the next dmSeen for the cursor. */
export async function readDmHistories(s: SweepState): Promise<Record<string, number>> {
  const { client, sinceMs, dmSeen, dmChannels, pool, resolveName, mentionsOwner } = s;
  const oldest = (sinceMs / 1000).toFixed(6);
  // busiest first, so a cap can only ever cut the quietest conversations
  const nextDmSeen: Record<string, number> = { ...dmSeen };
  const dmTargets = [...dmChannels.entries()]
    /* Nothing newer than the last sweep read here: no history call needed.
     * newestMs === 0 means "unknown" — the no-search fallback walks blind and
     * must always read, or the fallback would filter itself out entirely. */
    .filter(([id, { newestMs }]) => newestMs === 0 || newestMs > (dmSeen[id] ?? 0))
    .sort((a, b) => b[1].newestMs - a[1].newestMs)
    .slice(0, DM_HISTORY_CAP);
  for (const [channelId, { type: channelType, newestMs }] of dmTargets) {
    s.attempted++;
    try {
      const history = await client.conversations.history({
        channel: channelId,
        oldest,
        limit: 100,
      });
      /* Advance the skip cursor only AFTER the read succeeded. Otherwise one
       * transient failure (a 429, a blip) would mark the conversation as seen
       * and its messages would be lost until somebody writes there again. Only
       * a KNOWN newest ts is worth remembering; 0 means the fallback walked
       * blind. */
      if (newestMs > 0) nextDmSeen[channelId] = newestMs;
      for (const msg of history.messages ?? []) {
        if (msg.type !== "message" || !msg.ts || !msg.user) continue;
        if (!isHumanSubtype(msg.subtype)) continue; // joins, bot noise, etc.
        const text = messageText(msg);
        pool.push({
          channelId,
          channelName: channelType === "im" ? "DM" : "Group DM",
          channelType,
          threadTs: msg.thread_ts ?? null,
          ts: msg.ts,
          tsMs: tsToMs(msg.ts),
          userId: msg.user,
          userName: await resolveName(msg.user, msg.username),
          text,
          mentionsOwner: mentionsOwner(msg.text ?? ""),
          files: fileRefs(msg.files),
        });
      }
    } catch (err) {
      // one unreadable conversation (left the DM, revoked scope) must not abort
      // the sweep and throw away the mentions lane already fetched
      s.channelFailures++;
      s.lastErr = err;
      console.warn(
        `[slack] conversation ${channelId} failed:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
  return nextDmSeen;
}

/** Lane isolation: rethrows when the mentions search failed AND the DM lane
 * produced nothing; a partial failure only warns. */
export function throwIfNothingSucceeded(s: SweepState): void {
  const { searchFailed, searchErr, lastErr, listFailed, attempted, channelFailures } = s;
  // Nothing at all succeeded: surface it rather than reporting an empty sweep.
  // "The DM lane produced something" means we found conversations AND at least
  // one history call worked — so invalid_auth (which fails every lane) stays
  // loud, while a partial failure keeps whatever it managed to fetch.
  const dmLaneProduced = attempted > 0 && channelFailures < attempted;
  if (searchFailed && !dmLaneProduced) {
    const root = searchErr ?? lastErr;
    throw root instanceof Error ? root : new Error("slack sweep failed");
  }
  if (listFailed && !searchFailed) {
    // partial sweep: mentions are here, some DMs may be missing
    console.warn("[slack] DM lane incomplete — conversations.list failed mid-walk");
  }
}
