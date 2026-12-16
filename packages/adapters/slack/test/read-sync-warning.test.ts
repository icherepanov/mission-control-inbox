/* Inbound read-sync depends on conversations.info, which needs channels:read
 * and groups:read. A token without those scopes keeps working for everything
 * else, so the gap is silent: channel mention cards never clear when the owner
 * reads them in Slack. The sweep must SAY it, in a form the pipeline persists
 * and the Connections page shows. */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AdapterContext } from "@mission-control/core";
import type {
  ConversationsHistoryResponse,
  ConversationsListResponse,
  SearchMessagesResponse,
} from "@slack/web-api";
import { createSlackSourceWithClient, type SlackClientLike } from "../src/source";

const NOW = new Date("2026-07-18T12:00:00Z");
beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterAll(() => vi.useRealTimers());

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

const channelMsg = {
  ts: "1784415600.000100",
  user: "U0DANE",
  text: "<@U0OWNER> can you look at this?",
  channel: { id: "C0SUPPORT", name: "support", is_channel: true },
  permalink: "https://acme.slack.com/archives/C0SUPPORT/p1784415600000100",
};

/** a mention in a channel; conversations.info behaves per `infoMode` */
function client(infoMode: "ok" | "missing_scope" | "absent") {
  const infoCalls: string[] = [];
  const c: SlackClientLike = {
    search: {
      async messages(args: { query: string }) {
        if (args.query.startsWith("is:dm")) {
          return { messages: { paging: { pages: 1, page: 1 }, matches: [] } } as unknown as SearchMessagesResponse;
        }
        return { messages: { matches: [channelMsg] } } as unknown as SearchMessagesResponse;
      },
    },
    conversations: {
      async list() {
        return { channels: [] } as unknown as ConversationsListResponse;
      },
      async history() {
        return { messages: [] } as unknown as ConversationsHistoryResponse;
      },
      ...(infoMode === "absent"
        ? {}
        : {
            async info(args: { channel: string }) {
              infoCalls.push(args.channel);
              if (infoMode === "missing_scope") throw new Error("missing_scope");
              return { ok: true, channel: { id: args.channel, last_read: "1784415700.000000" } };
            },
          }),
    },
    users: { async info() { return { ok: true, user: { id: "U0DANE", real_name: "Dane Foley" } }; } } as unknown as SlackClientLike["users"],
  };
  return { c, infoCalls };
}

describe("read-sync degraded by a missing scope is reported, not swallowed", () => {
  it("a token without channels:read yields a warning that names the reconnect", async () => {
    const { c, infoCalls } = client("missing_scope");
    const res = await createSlackSourceWithClient(c, ctx).poll(null);
    expect(infoCalls).toEqual(["C0SUPPORT"]); // it did try
    expect(res.readMarks).toBeUndefined(); // and got no cursor
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings![0]).toMatch(/channels:read/);
    expect(res.warnings![0]).toMatch(/Reconnect Slack/);
    // the card itself is unaffected — the sweep still worked
    expect(res.items).toHaveLength(1);
  });

  it("a healthy token yields the cursor and no warning", async () => {
    const { c } = client("ok");
    const res = await createSlackSourceWithClient(c, ctx).poll(null);
    expect(res.readMarks).toEqual([{ channel: "C0SUPPORT", lastReadTs: 1784415700000 }]);
    expect(res.warnings).toBeUndefined();
  });

  it("a client with no conversations.info at all is not a warning (nothing was attempted)", async () => {
    const { c } = client("absent");
    const res = await createSlackSourceWithClient(c, ctx).poll(null);
    expect(res.warnings).toBeUndefined();
  });
});
