/* Slack conversation grouping. CRITICAL invariants:
 *
 *   - one item per (channelId + thread root); NEVER one item per message
 *   - root = threadTs when present
 *   - non-threaded im/mpim messages group per channel into rolling windows:
 *     a gap > dmGapHours (default 8h) between consecutive messages starts a
 *     NEW item; the window start ts is appended to the id
 *   - non-threaded channel/group messages: root = the message ts
 *   - duplicate (channelId, ts) messages merge; mention flags OR together
 *   - groups with zero non-owner messages are dropped
 *   - ts = last NON-OWNER message; firstTs = first message of the group
 */

import type { CanonicalItem, Msg, MsgFile } from "@mission-control/core";
import { CanonicalItemSchema, cleanSlack, contentHash } from "@mission-control/core";

export interface NormalizedSlackMsg {
  channelId: string;
  channelName: string;
  channelType: "im" | "mpim" | "channel" | "group";
  /** Slack thread root ts ("1784278800.000102") or null for non-threaded */
  threadTs: string | null;
  /** raw Slack ts string — stable message id within a channel */
  ts: string;
  /** epoch ms */
  tsMs: number;
  userId: string;
  userName: string;
  /** raw Slack markup text (cleanSlack is applied during grouping) */
  text: string;
  permalink?: string;
  /** literal "<@OWNER_ID>" was present in the raw text */
  mentionsOwner: boolean;
  /** human-readable participant list when the source provides one */
  participants?: string;
  /** context message fetched around an in-channel mention: group it with the
   * mention's item (root = the mention's ts) instead of its own root */
  groupRoot?: string;
  /** files uploaded with the message (subtype "file_share") */
  files?: MsgFile[];
  /** fetched because the owner takes part in this thread and it has unread
   * replies (Slack's "Threads" view). Without an @ it is still addressed to
   * the owner: people answer what the owner asked there. */
  followed?: boolean;
  /** reached the owner through @here / @channel / @everyone: the whole room,
   * not the owner by name. Louder than channel chatter, quieter than a mention */
  broadcast?: boolean;
}

export interface GroupSlackOpts {
  ownerSlackId: string;
  /** mission-control user id for CanonicalItem.userId */
  userId: string;
  /** rolling-window gap for non-threaded DM/group-DM messages (default 8) */
  dmGapHours?: number;
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || "?";
}

function isDmType(t: NormalizedSlackMsg["channelType"]): boolean {
  return t === "im" || t === "mpim";
}

/** newest message in the list that carries a permalink */
function lastPermalink(msgs: NormalizedSlackMsg[]): string | undefined {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const p = msgs[i]!.permalink;
    if (p) return p;
  }
  return undefined;
}

/** PURE function — golden-tested. Turns a flat pool of normalized Slack
 * messages into CanonicalItems, one per conversation. */
export function groupSlackMessages(
  msgs: NormalizedSlackMsg[],
  opts: GroupSlackOpts,
): CanonicalItem[] {
  const gapMs = (opts.dmGapHours ?? 8) * 3_600_000;

  /* 1. Dedupe by (channelId, ts) — the same message can arrive from both the
   * mention search and the DM history sweep. Mention flags OR together. */
  const byMsg = new Map<string, NormalizedSlackMsg>();
  for (const m of msgs) {
    const key = m.channelId + "|" + m.ts;
    const prev = byMsg.get(key);
    if (!prev) {
      byMsg.set(key, { ...m });
    } else {
      byMsg.set(key, {
        ...prev,
        ...m,
        threadTs: m.threadTs ?? prev.threadTs,
        permalink: m.permalink || prev.permalink,
        participants: m.participants || prev.participants,
        userName: m.userName || prev.userName,
        mentionsOwner: prev.mentionsOwner || m.mentionsOwner,
        groupRoot: prev.groupRoot ?? m.groupRoot,
        followed: prev.followed || m.followed,
        broadcast: prev.broadcast || m.broadcast,
        // the DM-history copy carries files; the search-match copy may not
        files: m.files?.length ? m.files : prev.files,
      });
    }
  }
  const all = [...byMsg.values()].sort((a, b) => a.tsMs - b.tsMs);

  /* 2. Assign each message to a group root. */
  const groups = new Map<string, NormalizedSlackMsg[]>();
  /** per-channel rolling window state for non-threaded DM messages */
  const dmWindow = new Map<string, { lastTsMs: number; startTs: string }>();
  for (const m of all) {
    let root: string;
    if (m.threadTs) {
      root = m.threadTs;
    } else if (m.groupRoot && !m.mentionsOwner) {
      // context fetched around a channel mention rides with that mention's
      // item — unless the message itself mentions the owner, in which case
      // it is a real mention and keeps its own card
      root = m.groupRoot;
    } else if (isDmType(m.channelType)) {
      const w = dmWindow.get(m.channelId);
      if (!w || m.tsMs - w.lastTsMs > gapMs) {
        // gap > dmGapHours starts a NEW item; window start ts goes in the id
        dmWindow.set(m.channelId, { lastTsMs: m.tsMs, startTs: m.ts });
        root = "chan:" + m.ts;
      } else {
        w.lastTsMs = m.tsMs;
        root = "chan:" + w.startTs;
      }
    } else {
      root = m.ts;
    }
    const key = m.channelId + "|" + root;
    const arr = groups.get(key);
    if (arr) arr.push(m);
    else groups.set(key, [m]);
  }

  /* 3. Build one CanonicalItem per group. */
  const items: CanonicalItem[] = [];
  for (const [key, groupMsgs] of groups) {
    const sorted = groupMsgs; // already ts-ascending
    const others = sorted.filter((m) => m.userId !== opts.ownerSlackId);
    if (others.length === 0) continue; // owner-only groups are dropped

    const clean = (t: string) => cleanSlack(t, opts.ownerSlackId);
    const last = others[others.length - 1]!;
    const first = sorted[0]!;
    const mention = others.some((m) => m.mentionsOwner);
    const dm = isDmType(first.channelType);
    const kind = mention
      ? "mention"
      : dm
        ? "dm"
        : sorted.some((m) => m.followed)
          ? "thread"
          : others.some((m) => m.broadcast)
            ? "broadcast"
            : "channel";

    const names = [...new Set(others.map((m) => firstName(m.userName)))].slice(0, 3);
    const title = dm ? "DM · " + names.join(", ") : first.channelName;

    const transcript: Msg[] = sorted.slice(-10).map((m) => {
      // the file rides in the TEXT too ("[file: pitch.pdf]"), so the digest
      // and the snippet know something was shared even before the UI renders
      // the chip — a file-only message otherwise reads as an empty line
      const marker = (m.files ?? [])
        // brackets out of the NAME: "[file: report [final].pdf]" cannot be
        // parsed back out of the text, and the UI's marker stripper would eat
        // the rest of the sentence with it
        .map((f) => `[file: ${f.name.replace(/[[\]]/g, "")}]`)
        .join(" ");
      const body = clean(m.text).slice(0, 500);
      return {
        from: m.userName,
        me: m.userId === opts.ownerSlackId,
        ts: m.tsMs,
        text: body && marker ? body + " " + marker : body || marker,
        ...(m.files?.length ? { files: m.files } : {}),
      };
    });
    const snippet = transcript
      .filter((t) => !t.me)
      .slice(-4)
      .map((t) => firstName(t.from) + ": " + t.text.slice(0, 160))
      .join("\n");

    /* The link the card opens. Newest NON-OWNER message first: `ts` is that
     * message and the card is about what THEY said, so when the owner has
     * already typed something below it, the link must still land on the message
     * that needs answering. Any permalink beats the generic fallback, which
     * opens Slack without ever reaching the conversation. */
    const canonical =
      lastPermalink(others) ?? lastPermalink(sorted) ?? "https://app.slack.com";

    const ts = last.tsMs;
    items.push(
      CanonicalItemSchema.parse({
        id: "slack:" + key,
        userId: opts.userId,
        source: "slack",
        kind,
        title,
        from: { name: last.userName, externalId: last.userId },
        participants: [...new Set(others.map((m) => m.userName))],
        ts,
        firstTs: first.tsMs,
        body: { snippet, transcript },
        urls: { canonical, related: [] },
        sourceMeta: {
          channel: first.channelName,
          participants: sorted.find((m) => m.participants)?.participants ?? "",
          count: sorted.length,
          // A shape marker for the shared files, and the reason it exists: the
          // sweep rewrites a row's BODY only when the contentHash or the
          // sourceMeta changed, and adding a URL to a file changes neither — so
          // an already-stored conversation would keep its old file refs
          // forever. Bump this when the MsgFile shape changes: it lets those
          // rows through the metaOnly path, without touching the contentHash and
          // paying for a fresh AI brief.
          ...(sorted.some((m) => m.files?.length) ? { filesV: 3 } : {}),
          // Same trick as filesV, for the same reason: a row is rewritten only
          // when its contentHash or its sourceMeta changed, and gaining a real
          // permalink changes neither. Without this marker a conversation stored
          // with the https://app.slack.com fallback would keep it forever.
          ...(canonical === "https://app.slack.com" ? {} : { linkV: 1 }),
        },
        contentHash: contentHash(title + snippet + String(ts)),
      }),
    );
  }
  return items.sort((a, b) => b.ts - a.ts);
}
