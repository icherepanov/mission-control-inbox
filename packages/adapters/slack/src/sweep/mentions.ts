import type { SlackClientLike } from "../client";
import type { NormalizedSlackMsg } from "../grouping";
import {
  ADDRESSED_QUERY_CAP, CONTEXT_BEFORE_LIMIT, CONTEXT_FETCH_CAP, THREAD_CONTEXT_LIMIT,
} from "../limits";
import { messageText } from "../message-text";
import { fileRefs, isHumanSubtype, tsToMs } from "../normalize";
import type { SearchMatch, SweepState } from "./state";

/* (a) mentions via search.messages. */
export async function searchMentions(s: SweepState): Promise<void> {
  const { client, ownerSlackId, afterDay } = s;
  let matches: NonNullable<
    Awaited<ReturnType<SlackClientLike["search"]["messages"]>>["messages"]
  >["matches"] = [];
  try {
    const search = await client.search.messages({
      query: `<@${ownerSlackId}> after:${afterDay}`,
      count: 100,
      sort: "timestamp",
      sort_dir: "desc",
    });
    matches = search.messages?.matches ?? [];
  } catch (err) {
    s.searchFailed = true;
    s.searchErr = err;
    s.lastErr = err;
    console.warn("[slack] mentions lane failed:", err instanceof Error ? err.message : err);
  }
  for (const match of matches ?? []) await ingestMatch(s, match);
}

/** one search match into the pool (+ its context target). `addressed`
 * marks a match that reaches the owner without "<@ID>": a group the owner is
 * in ("group") or the whole room ("broadcast"). */
async function ingestMatch(
  s: SweepState,
  match: SearchMatch,
  addressed?: "group" | "broadcast",
): Promise<void> {
  const { sinceMs, pool, resolveName, mentionsOwner, contextTargets } = s;
  const ch = match.channel;
  if (!match.ts || !ch?.id) return;
  const tsMs = tsToMs(match.ts);
  if (tsMs < sinceMs) return;
  const channelType: NormalizedSlackMsg["channelType"] = ch.is_im
    ? "im"
    : ch.is_mpim || match.is_mpim
      ? "mpim"
      : ch.is_group || ch.is_private
        ? "group"
        : "channel";
  // search permalinks carry thread_ts for threaded messages: the thread root
  // comes from there
  const threadTs = match.permalink?.match(/[?&]thread_ts=([\d.]+)/)?.[1] ?? null;
  // a forwarded message says nothing in `text` (see messageText)
  const text = messageText(match);
  const channelName =
    channelType === "im" ? "DM" : channelType === "mpim" ? "Group DM" : ch.name ?? "Slack";
  pool.push({
    channelId: ch.id,
    channelName,
    channelType,
    threadTs,
    ts: match.ts,
    tsMs,
    userId: match.user ?? "",
    userName: match.user
      ? await resolveName(match.user, match.username)
      : match.username || "?",
    text,
    permalink: match.permalink,
    // keyed on the RAW text like every other lane: the composed text folds
    // in forwarded quotes, and an owner-mention inside somebody's forwarded
    // OLD thread must not read as a fresh mention (grouping OR-merges the
    // flag, and mention cards are mute-immune — a false one is loud)
    // a group mention counts like one by name: Slack notifies the owner, and
    // so does this app
    mentionsOwner: addressed === "group" || mentionsOwner(match.text ?? ""),
    ...(addressed === "broadcast" ? { broadcast: true } : {}),
    // search matches are only partially typed; files ride along when present
    files: fileRefs((match as { files?: unknown }).files),
  });
  // threads need context everywhere (history never returns replies); plain
  // in-channel mentions need it in channels/groups only — DM surroundings
  // arrive via the DM lane (dms.ts)
  if (threadTs || channelType === "channel" || channelType === "group") {
    contextTargets.push({ channelId: ch.id, channelName, channelType, ts: match.ts, tsMs, threadTs });
  }
}

/* (a1) the rest of what Slack counts as "mentions & reactions": a user group
 * the owner belongs to, and the whole room (@here, @channel, @everyone).
 * Search indexes these as the literal "@here" / "@handle", so each query is
 * followed by a check on the raw markup — a message that merely says the
 * word "here" matches the text search and must not become a card. Groups
 * need usergroups:read; a token without it gets a warning, not a failure. */
export async function searchAddressed(s: SweepState): Promise<void> {
  const { client, ownerSlackId, afterDay, addressedQueries } = s;
  const groupIds: string[] = [];
  if (client.usergroups) {
    try {
      const res = await client.usergroups.list({ include_users: true });
      for (const g of res.usergroups ?? []) {
        if (g.id && g.handle && (g.users ?? []).includes(ownerSlackId)) {
          groupIds.push(g.id);
          addressedQueries.push({ query: `@${g.handle}`, markup: `<!subteam^${g.id}`, kind: "group" });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/missing_scope/i.test(msg)) s.groupsMissingScope = true;
      else console.warn("[slack] usergroups lane failed:", msg);
    }
  }
  let addressedFound = 0;
  for (const q of addressedQueries.slice(0, ADDRESSED_QUERY_CAP)) {
    try {
      const res = await client.search.messages({
        query: `${q.query} after:${afterDay}`,
        count: 50,
        sort: "timestamp",
        sort_dir: "desc",
      });
      for (const m of res.messages?.matches ?? []) {
        if (!(m.text ?? "").includes(q.markup)) continue;
        // the owner's own @here is not a message to the owner
        if (m.user === ownerSlackId) continue;
        addressedFound++;
        await ingestMatch(s, m, q.kind);
      }
    } catch (err) {
      console.warn(`[slack] ${q.query} lane failed:`, err instanceof Error ? err.message : err);
    }
  }
  console.log(
    `[slack] addressed: groups=${groupIds.length}${s.groupsMissingScope ? " (no usergroups:read)" : ""} found=${addressedFound}`,
  );
}

/* (a2) context around mentions. A mention found by search is ONE message;
 * in a channel nothing around it is ever swept, so the card would show a reply
 * with no trace of what it answers ("@user done": done WHAT?). Threaded
 * mentions pull the thread; in-channel mentions pull the few messages just
 * before them, attached to the mention's item via groupRoot. Newest first,
 * hard-capped, per-target best effort. */
export async function fetchMentionContext(s: SweepState): Promise<void> {
  const { client, sinceMs, pool, resolveName, mentionsOwner, contextTargets, seenContextRoots } = s;
  let contextCalls = 0;
  for (const t of contextTargets.sort((a, b) => b.tsMs - a.tsMs)) {
    const rootKey = t.channelId + "|" + (t.threadTs ?? t.ts);
    if (seenContextRoots.has(rootKey)) continue;
    seenContextRoots.add(rootKey);
    if (contextCalls >= CONTEXT_FETCH_CAP) break;
    contextCalls++;
    try {
      if (t.threadTs) {
        if (!client.conversations.replies) continue;
        const res = await client.conversations.replies({
          channel: t.channelId,
          ts: t.threadTs,
          limit: THREAD_CONTEXT_LIMIT,
        });
        for (const msg of res.messages ?? []) {
          if (msg.type !== "message" || !msg.ts || !msg.user) continue;
          if (!isHumanSubtype(msg.subtype)) continue;
          const text = messageText(msg);
          // Keyed on what THIS person wrote, never on a message they merely
          // forwarded: a forward of an old thread that happened to mention the
          // owner would otherwise spawn a fresh card for it.
          const mentions = mentionsOwner(msg.text ?? "");
          pool.push({
            channelId: t.channelId,
            channelName: t.channelName,
            channelType: t.channelType,
            threadTs: t.threadTs,
            ts: msg.ts,
            tsMs: tsToMs(msg.ts),
            userId: msg.user,
            userName: await resolveName(msg.user, msg.username),
            text,
            mentionsOwner: mentions,
            files: fileRefs(msg.files),
          });
        }
      } else {
        const res = await client.conversations.history({
          channel: t.channelId,
          latest: t.ts,
          inclusive: false,
          limit: CONTEXT_BEFORE_LIMIT,
        });
        for (const msg of res.messages ?? []) {
          if (msg.type !== "message" || !msg.ts || !msg.user) continue;
          if (!isHumanSubtype(msg.subtype)) continue;
          const text = messageText(msg);
          const tsMs = tsToMs(msg.ts);
          pool.push({
            channelId: t.channelId,
            channelName: t.channelName,
            channelType: t.channelType,
            // context ALWAYS rides with its mention: even a thread parent is
            // just a line of context here, never a root that spawns a card
            threadTs: null,
            groupRoot: t.ts,
            ts: msg.ts,
            tsMs,
            userId: msg.user,
            userName: await resolveName(msg.user, msg.username),
            text,
            // an owner-mention OLDER than the sweep window was handled (or
            // missed) long ago — flagging it would resurrect it as a brand
            // new card; inside the window it keeps its own card as usual
            mentionsOwner: tsMs >= sinceMs && mentionsOwner(msg.text ?? ""),
            files: fileRefs(msg.files),
          });
        }
      }
    } catch (err) {
      // context is enrichment, not truth — the mention still surfaces bare
      console.warn(
        `[slack] context fetch failed for ${t.channelId}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
}
