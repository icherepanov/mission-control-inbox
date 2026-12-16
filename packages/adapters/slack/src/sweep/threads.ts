import type { NormalizedSlackMsg } from "../grouping";
import { FOLLOWED_THREAD_CAP, THREAD_CONTEXT_LIMIT } from "../limits";
import { messageText } from "../message-text";
import { fileRefs, isHumanSubtype, tsToMs } from "../normalize";
import type { SweepState } from "./state";

/* (a3) threads the owner takes part in. Slack notifies the owner about every
 * reply in a thread they wrote in (its "Threads" view), @ or not: "can you
 * confirm X?", the owner answers, the asker follows up in the same thread
 * without tagging them again. Neither main lane sees that follow-up: the
 * mention search keys on "<@ID>", the DM lane on DMs. So the owner's own
 * channel messages in the window name the threads, and each one with unread
 * replies (Slack's own per-thread cursor) is read. Newest first, capped. */
export async function readOwnThreads(s: SweepState): Promise<void> {
  const { client, ownerSlackId, afterDay, sinceMs, pool, resolveName, mentionsOwner, seenContextRoots } = s;
  if (client.conversations.replies) {
    const roots = new Map<string, { channelId: string; channelName: string; channelType: NormalizedSlackMsg["channelType"]; root: string; tsMs: number }>();
    try {
      const mine = await client.search.messages({
        query: `from:<@${ownerSlackId}> after:${afterDay}`,
        count: 100,
        sort: "timestamp",
        sort_dir: "desc",
      });
      for (const m of mine.messages?.matches ?? []) {
        const ch = m.channel;
        if (!m.ts || !ch?.id) continue;
        // DMs and group DMs: the DM lane already reads them whole
        if (ch.is_im || ch.is_mpim || m.is_mpim) continue;
        const tsMs = tsToMs(m.ts);
        if (tsMs < sinceMs) continue;
        // the owner's reply inside a thread names that thread; a top-level post
        // of theirs can itself become one (people reply under it)
        const root = m.permalink?.match(/[?&]thread_ts=([\d.]+)/)?.[1] ?? m.ts;
        const key = ch.id + "|" + root;
        if (seenContextRoots.has(key) || roots.has(key)) continue;
        roots.set(key, {
          channelId: ch.id,
          channelName: ch.name ?? "Slack",
          channelType: ch.is_group || ch.is_private ? "group" : "channel",
          root,
          tsMs,
        });
      }
    } catch (err) {
      // enrichment of coverage, not the core of the sweep
      console.warn("[slack] own-threads lane failed:", err instanceof Error ? err.message : err);
    }
    let followed = 0;
    let unread = 0;
    for (const t of [...roots.values()].sort((a, b) => b.tsMs - a.tsMs)) {
      if (followed >= FOLLOWED_THREAD_CAP) break;
      followed++;
      try {
        const res = await client.conversations.replies({
          channel: t.channelId,
          ts: t.root,
          limit: THREAD_CONTEXT_LIMIT,
        });
        const msgs = res.messages ?? [];
        const parent = (msgs[0] ?? {}) as { reply_count?: number; last_read?: string; latest_reply?: string };
        if (!parent.reply_count || !parent.latest_reply) continue;
        // read in Slack already: nothing waits for the owner here
        if (parent.last_read && parseFloat(parent.last_read) >= parseFloat(parent.latest_reply)) continue;
        const latest = msgs[msgs.length - 1];
        // the owner's own message is the newest: the others have to answer
        if (latest?.user === ownerSlackId) continue;
        if (tsToMs(parent.latest_reply) < sinceMs) continue;
        unread++;
        for (const msg of msgs) {
          if (msg.type !== "message" || !msg.ts || !msg.user) continue;
          if (!isHumanSubtype(msg.subtype)) continue;
          pool.push({
            channelId: t.channelId,
            channelName: t.channelName,
            channelType: t.channelType,
            threadTs: t.root,
            ts: msg.ts,
            tsMs: tsToMs(msg.ts),
            userId: msg.user,
            userName: await resolveName(msg.user, msg.username),
            text: messageText(msg),
            mentionsOwner: mentionsOwner(msg.text ?? ""),
            files: fileRefs(msg.files),
            followed: true,
          });
        }
      } catch (err) {
        console.warn(
          `[slack] thread ${t.channelId}/${t.root} failed:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
    console.log(`[slack] own threads: named=${roots.size} read=${followed} unread=${unread}`);
  }
}
