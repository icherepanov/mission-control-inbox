/* What Slack counts as reaching the owner without "<@ID>": a user group they
 * are in (@gro) and the whole room (@here / @channel / @everyone). Slack's own
 * badge counts both. */

import { describe, expect, it } from "vitest";
import type { AdapterContext } from "@mission-control/core";
import type { ConversationsHistoryResponse, ConversationsListResponse, SearchMessagesResponse } from "@slack/web-api";
import { createSlackSourceWithClient, type SlackClientLike } from "../src/source";

const NOW = Date.now();
const sec = (hAgo: number) => ((NOW - hAgo * 3_600_000) / 1000).toFixed(6);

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

const chan = (id: string, name: string) => ({ id, name });
const byQuery: Record<string, object[]> = {
  "@gro": [
    { ts: sec(2), user: "U0DANE", text: "<!subteam^S0GRO|@gro> please review the draft by Monday", channel: chan("C0SUPPORT", "support") },
  ],
  "@here": [
    { ts: sec(3), user: "U0HELEN", text: "<!here> design review at 3", channel: chan("C0MKT", "marketing") },
    // the WORD here, no broadcast: text search matches it, the markup check must not
    { ts: sec(4), user: "U0THEO", text: "here you go", channel: chan("C0MKT", "marketing") },
    // the owner's own @here is not a message to the owner
    { ts: sec(5), user: "U0OWNER", text: "<!here> shipping tonight", channel: chan("C0MKT", "marketing") },
  ],
  "@channel": [],
  "@everyone": [],
};

function fake(groups: "ok" | "missing_scope") {
  const client: SlackClientLike = {
    search: {
      async messages(args: { query: string }) {
        const q = args.query.replace(/ after:.*$/, "");
        return { ok: true, messages: { matches: byQuery[q] ?? [] } } as unknown as SearchMessagesResponse;
      },
    },
    conversations: {
      async list() { return { channels: [] } as unknown as ConversationsListResponse; },
      async history() { return { messages: [] } as unknown as ConversationsHistoryResponse; },
    },
    users: {
      async info(args: { user: string }) { return { ok: true, user: { real_name: args.user.replace("U0", "") } }; },
    } as unknown as SlackClientLike["users"],
    usergroups: {
      async list() {
        if (groups === "missing_scope") throw new Error("An API error occurred: missing_scope");
        return {
          ok: true,
          usergroups: [
            { id: "S0GRO", handle: "gro", users: ["U0OWNER", "U0DANE"] },
            { id: "S0ENG", handle: "eng", users: ["U0THEO"] }, // not the owner's group
          ],
        };
      },
    },
  };
  return client;
}

describe("group and whole-room mentions", () => {
  it("a group the owner is in reads as a mention; @here as a broadcast; the word 'here' is nothing", async () => {
    const res = await createSlackSourceWithClient(fake("ok"), ctx).poll(null);
    const kinds = Object.fromEntries(res.items.map((i) => [i.id, i.kind]));
    expect(kinds).toEqual({
      [`slack:C0SUPPORT|${sec(2)}`]: "mention",
      [`slack:C0MKT|${sec(3)}`]: "broadcast",
    });
    expect(res.warnings ?? []).toEqual([]);
  });

  it("a token without usergroups:read still gets @here, and a warning that names the fix", async () => {
    const res = await createSlackSourceWithClient(fake("missing_scope"), ctx).poll(null);
    expect(res.items.map((i) => i.kind)).toEqual(["broadcast"]);
    expect(res.warnings?.[0]).toMatch(/usergroups:read.*Reconnect Slack/);
  });
});
