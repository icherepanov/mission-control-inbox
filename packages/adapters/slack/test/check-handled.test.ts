/* The universal half of inbound read-sync for Slack: the pipeline hands the
 * adapter every OPEN card and it checks each card's conversation against the
 * person's read cursor, not only channels with activity in this sweep's
 * window. A #general mention from last week has no recent activity, so the
 * sweep's own readMarks never ask for its cursor. */

import { describe, expect, it } from "vitest";
import type { AdapterContext } from "@mission-control/core";
import type { ConversationsHistoryResponse, ConversationsListResponse, SearchMessagesResponse } from "@slack/web-api";
import { createSlackSourceWithClient, type SlackClientLike } from "../src/source";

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

function client(lastRead: Record<string, string | Error>) {
  const asked: string[] = [];
  const c: SlackClientLike = {
    search: { async messages() { return { messages: { matches: [] } } as unknown as SearchMessagesResponse; } },
    conversations: {
      async list() { return { channels: [] } as unknown as ConversationsListResponse; },
      async history() { return { messages: [] } as unknown as ConversationsHistoryResponse; },
      async info(args: { channel: string }) {
        asked.push(args.channel);
        const v = lastRead[args.channel];
        if (v instanceof Error) throw v;
        return { ok: true, channel: { id: args.channel, last_read: v } };
      },
    },
    users: { async info() { return { ok: true, user: {} }; } } as unknown as SlackClientLike["users"],
  };
  return { c, asked };
}

const card = (id: string, tsIso: string) => ({
  id,
  kind: "mention",
  ts: Date.parse(tsIso),
  createdAt: Date.parse(tsIso) + 60_000,
  sourceMeta: {},
});

describe("checkHandled: the read cursor of EVERY open card's conversation", () => {
  it("resolves cards at or before the cursor, keeps the ones after it, skips what it cannot read", async () => {
    // last_read in #general = 2026-09-05 12:00 UTC
    const { c, asked } = client({
      C0GENERAL: "1788609600.000000",
      C0SUPPORT: new Error("channel_not_found"),
    });
    const res = await createSlackSourceWithClient(c, ctx).checkHandled!([
      card("slack:C0GENERAL|1788508800.000100", "2026-09-04T08:00:00.000Z"), // before the cursor → read
      card("slack:C0GENERAL|1788700000.000000", "2026-09-06T13:06:40.000Z"), // after → still open
      card("slack:C0SUPPORT|1787745600.000100", "2026-08-26T12:00:00.000Z"), // cursor unreadable → untouched
    ]);
    expect(res).toEqual([{ id: "slack:C0GENERAL|1788508800.000100", evidence: "conversation read in Slack" }]);
    // one info call per conversation, not per card
    expect(asked.sort()).toEqual(["C0GENERAL", "C0SUPPORT"]);
  });

  it("a DM window resolves by the channel cursor", async () => {
    const { c } = client({ D0RORY: "1788900000.000000" });
    const res = await createSlackSourceWithClient(c, ctx).checkHandled!([
      card("slack:D0RORY|chan:1788868800.000100", "2026-09-08T12:00:00.000Z"),
    ]);
    expect(res).toEqual([{ id: "slack:D0RORY|chan:1788868800.000100", evidence: "conversation read in Slack" }]);
  });

  /* Helen follows up in a #marketing thread. The thread's own cursor still sits
   * on the owner's earlier reply, while the channel's has moved past the new
   * message because the owner glanced at #marketing. Judged by the channel, the
   * card would close as "read in Slack" with the reply unread. */
  it("a thread is judged by ITS cursor, never the channel's", async () => {
    const { c, asked } = client({ C0MKT: "1790341200.000000" }); // channel read past everything
    const replied: string[] = [];
    c.conversations.replies = async (args: { channel: string; ts: string }) => {
      replied.push(args.ts);
      const threads: Record<string, object> = {
        // unread: the thread's cursor is on the owner's own reply, Helen wrote after it
        "1790251200.000100": { ts: "1790251200.000100", reply_count: 5, last_read: "1790258400.000200", latest_reply: "1790337600.000300" },
        // read to the end in Slack
        "1790164800.000100": { ts: "1790164800.000100", reply_count: 3, last_read: "1790168400.000200", latest_reply: "1790168400.000200" },
        // a thread Slack gives no cursor for: cannot tell
        "1790100000.000000": { ts: "1790100000.000000", reply_count: 2 },
      };
      return { ok: true, messages: [threads[args.ts] ?? { ts: args.ts }] } as unknown as ConversationsHistoryResponse;
    };
    const res = await createSlackSourceWithClient(c, ctx).checkHandled!([
      card("slack:C0MKT|1790251200.000100", "2026-09-25T12:00:00.000Z"), // unread thread → stays
      card("slack:C0MKT|1790164800.000100", "2026-09-23T13:00:00.000Z"), // read thread → resolves
      card("slack:C0MKT|1790100000.000000", "2026-09-22T18:00:00.000Z"), // no cursor → stays
      card("slack:C0MKT|1790000000.000000", "2026-09-21T14:13:20.000Z"), // no replies → channel cursor
    ]);
    expect(res.map((r) => r.id).sort()).toEqual([
      "slack:C0MKT|1790000000.000000",
      "slack:C0MKT|1790164800.000100",
    ]);
    expect(res.find((r) => r.id.endsWith("1790164800.000100"))?.evidence).toBe("thread read in Slack");
    expect(replied.length).toBe(4);
    // the channel cursor was only needed for the plain message, and only once
    expect(asked).toEqual(["C0MKT"]);
  });

  it("a card on Wait is never closed by a read", async () => {
    const { c, asked } = client({ D0RORY: "1788900000.000000" });
    const res = await createSlackSourceWithClient(c, ctx).checkHandled!([
      { ...card("slack:D0RORY|chan:1788868800.000100", "2026-09-08T12:00:00.000Z"), snoozedUntil: Date.now() + 3_600_000 },
    ]);
    expect(res).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("with nothing open it makes no call at all", async () => {
    const { c, asked } = client({});
    expect(await createSlackSourceWithClient(c, ctx).checkHandled!([])).toEqual([]);
    expect(asked).toEqual([]);
  });
});
