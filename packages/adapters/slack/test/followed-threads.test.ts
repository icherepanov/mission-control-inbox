/* Replies in a thread the owner wrote in, with no @: Slack's "Threads" view.
 * "Can you confirm X?" → the owner answers → the asker follows up in the same
 * thread without tagging them again. The mention search keys on "<@ID>" and the
 * DM lane on DMs, so only this lane can turn that follow-up into a card. */

import { describe, expect, it } from "vitest";
import type { AdapterContext } from "@mission-control/core";
import type { ConversationsHistoryResponse, ConversationsListResponse, SearchMessagesResponse } from "@slack/web-api";
import { createSlackSourceWithClient, type SlackClientLike } from "../src/source";

const NOW = Date.now();
const sec = (msAgo: number) => ((NOW - msAgo) / 1000).toFixed(6);
const H = 3_600_000;

const ctx: AdapterContext = {
  userId: "alex@acme.example",
  config: {
    owner: { email: "alex@acme.example", name: "Alex", firstName: "Alex", slackUserId: "U0OWNER" },
    linear: { triageTeam: "GRO", triageStatus: "Triage", lookbackDays: 7 },
    slack: { lookbackDays: 3 },
    freshHours: 24,
  },
  credentials: { userToken: "xoxp-fake" },
};

// three threads the owner wrote in, in #marketing
const UNREAD = sec(5 * H); // Helen replied after the owner's answer, unread
const READ = sec(6 * H); // replies exist, all read in Slack
const MINE_LAST = sec(7 * H); // the owner wrote the newest message

const threads: Record<string, { parent: object; msgs: object[] }> = {
  [UNREAD]: {
    parent: { reply_count: 2, last_read: sec(4 * H), latest_reply: sec(1 * H) },
    msgs: [
      { type: "message", ts: UNREAD, user: "U0HELEN", text: "confirm the new signup copy?" },
      { type: "message", ts: sec(4 * H), user: "U0OWNER", text: "yes, the short version" },
      { type: "message", ts: sec(1 * H), user: "U0HELEN", text: "which button label, Start or Try it?" },
    ],
  },
  [READ]: {
    parent: { reply_count: 1, last_read: sec(2 * H), latest_reply: sec(2 * H) },
    msgs: [
      { type: "message", ts: READ, user: "U0OWNER", text: "shipping today" },
      { type: "message", ts: sec(2 * H), user: "U0DANE", text: "nice" },
    ],
  },
  [MINE_LAST]: {
    parent: { reply_count: 1, last_read: sec(6 * H), latest_reply: sec(3 * H) },
    msgs: [
      { type: "message", ts: MINE_LAST, user: "U0THEO", text: "thoughts?" },
      { type: "message", ts: sec(3 * H), user: "U0OWNER", text: "looks good" },
    ],
  },
};

function fake() {
  const repliesAsked: string[] = [];
  const client: SlackClientLike = {
    search: {
      async messages(args: { query: string }) {
        if (!args.query.startsWith("from:")) return { ok: true, messages: { matches: [] } } as unknown as SearchMessagesResponse;
        const chan = { id: "C0MKT", name: "marketing" };
        return {
          ok: true,
          messages: {
            matches: [
              // the owner's reply inside the unread thread: the permalink names the root
              { ts: sec(4 * H), user: "U0OWNER", channel: chan, permalink: `https://x.slack.com/archives/C0MKT/p1?thread_ts=${UNREAD}&cid=C0MKT` },
              // the owner's top-level posts that became threads
              { ts: READ, user: "U0OWNER", channel: chan, permalink: "https://x.slack.com/archives/C0MKT/p2" },
              { ts: sec(3 * H), user: "U0OWNER", channel: chan, permalink: `https://x.slack.com/archives/C0MKT/p3?thread_ts=${MINE_LAST}&cid=C0MKT` },
              // a DM: the DM lane's job, not this one
              { ts: sec(1 * H), user: "U0OWNER", channel: { id: "D0RORY", is_im: true } },
            ],
          },
        } as unknown as SearchMessagesResponse;
      },
    },
    conversations: {
      async list() { return { channels: [] } as unknown as ConversationsListResponse; },
      async history() { return { messages: [] } as unknown as ConversationsHistoryResponse; },
      async replies(args: { channel: string; ts: string }) {
        repliesAsked.push(args.ts);
        const t = threads[args.ts];
        const msgs = t ? t.msgs.map((m, i) => (i === 0 ? { ...m, ...t.parent } : m)) : [];
        return { ok: true, messages: msgs } as unknown as ConversationsHistoryResponse;
      },
    },
    users: {
      async info(args: { user: string }) {
        return { ok: true, user: { real_name: args.user.replace("U0", "") } };
      },
    } as unknown as SlackClientLike["users"],
  };
  return { client, repliesAsked };
}

describe("own-threads lane", () => {
  it("turns an unread reply in the owner's thread into a card, and nothing else", async () => {
    const { client, repliesAsked } = fake();
    const { items } = await createSlackSourceWithClient(client, ctx).poll(null);
    expect(items.map((i) => i.id)).toEqual([`slack:C0MKT|${UNREAD}`]);
    const card = items[0]!;
    expect(card.kind).toBe("thread");
    expect(card.from.name).toBe("HELEN");
    expect(card.body.snippet).toContain("which button label");
    // each thread read once; the DM never
    expect(repliesAsked.sort()).toEqual([UNREAD, READ, MINE_LAST].sort());
  });
});
