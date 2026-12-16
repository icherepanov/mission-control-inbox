/* Contract test: fixtures in the shape of the Slack Web API -> normalize -> group,
 * end-to-end through createSlackSourceWithClient. A fixture-backed fake client
 * is injected, so nothing hits the network. Parser changes must break this. */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ConversationsHistoryResponse,
  ConversationsListResponse,
  SearchMessagesResponse,
  UsersInfoResponse,
} from "@slack/web-api";
import type { AdapterContext, CanonicalItem } from "@mission-control/core";
import { CanonicalItemSchema } from "@mission-control/core";
import { createSlackSourceWithClient, type SlackClientLike } from "../src/source";
import searchFixture from "../fixtures/search-messages.mentions.json";
import listFixture from "../fixtures/conversations-list.json";
import historyRory from "../fixtures/conversations-history.D03RORY.json";
import historyMpim from "../fixtures/conversations-history.G05MPIM.json";
import contextGrowth from "../fixtures/conversations-history.C0GROWTH.context.json";
import repliesGro from "../fixtures/conversations-replies.C0GRO.json";
import usersFixture from "../fixtures/users-info.json";

const NOW = new Date("2026-07-18T12:00:00Z"); // fixtures are dated around 2026-07-17

const ctx: AdapterContext = {
  userId: "user-1",
  config: {
    owner: {
      email: "alex@acme.example",
      name: "Alex Montgomery",
      firstName: "Alex",
      slackUserId: "U02OWNER",
    },
    linear: { triageTeam: "GRO", triageStatus: "Triage", lookbackDays: 7 },
    slack: { lookbackDays: 3 },
    freshHours: 24,
  },
  credentials: { userToken: "xoxp-fake" },
};

interface CallLog {
  searchQueries: string[];
  historyChannels: string[];
  historyOldest: string[];
  /** history calls with `latest` set — the context-before-a-mention fetch */
  contextFetches: { channel: string; latest: string }[];
  repliesFetches: { channel: string; ts: string }[];
  usersInfoIds: string[];
}

function makeFakeClient(): { client: SlackClientLike; calls: CallLog } {
  const calls: CallLog = {
    searchQueries: [],
    historyChannels: [],
    historyOldest: [],
    contextFetches: [],
    repliesFetches: [],
    usersInfoIds: [],
  };
  const histories: Record<string, unknown> = {
    D03RORY: historyRory,
    G05MPIM: historyMpim,
  };
  /* What `is:dm after:<day>` returns for these fixtures: the newest message of
   * each DM, which is all the sweep needs to know WHICH conversations
   * to read. Derived from the histories themselves so a fixture edit cannot
   * leave the two lanes describing different worlds. */
  const dmSearchFixture = {
    messages: {
      paging: { pages: 1, page: 1 },
      matches: Object.entries(histories).flatMap(([channel, fixture]) => {
        const msgs = ((fixture as { messages?: { ts?: string; user?: string }[] }).messages ?? [])
          .filter((m) => m.ts && m.user);
        const newest = msgs.sort((a, b) => Number(b.ts) - Number(a.ts))[0];
        return newest
          ? [
              {
                ts: newest.ts,
                user: newest.user,
                channel: { id: channel, is_im: channel.startsWith("D"), is_mpim: channel.startsWith("G") },
              },
            ]
          : [];
      }),
    },
  };
  const contexts: Record<string, unknown> = {
    C0GROWTH: contextGrowth,
  };
  const replies: Record<string, unknown> = {
    "C0GRO|1784278800.000102": repliesGro,
  };
  const client: SlackClientLike = {
    search: {
      async messages(args) {
        calls.searchQueries.push(args.query);
        // the sweep asks twice: once for mentions, once for "which DMs moved"
        if (args.query.startsWith("is:dm")) {
          return (args.page && args.page > 1
            ? { messages: { matches: [], paging: { pages: 1, page: args.page } } }
            : dmSearchFixture) as unknown as SearchMessagesResponse;
        }
        return searchFixture as unknown as SearchMessagesResponse;
      },
    },
    conversations: {
      async list() {
        return listFixture as unknown as ConversationsListResponse;
      },
      async history(args) {
        if (args.latest) {
          calls.contextFetches.push({ channel: args.channel, latest: args.latest });
          const ctxFixture = contexts[args.channel];
          if (!ctxFixture) throw new Error(`no context fixture for ${args.channel}`);
          return ctxFixture as ConversationsHistoryResponse;
        }
        calls.historyChannels.push(args.channel);
        if (args.oldest) calls.historyOldest.push(args.oldest);
        const fixture = histories[args.channel];
        if (!fixture) throw new Error(`no history fixture for ${args.channel}`);
        return fixture as ConversationsHistoryResponse;
      },
      async replies(args) {
        calls.repliesFetches.push({ channel: args.channel, ts: args.ts });
        const fixture = replies[`${args.channel}|${args.ts}`];
        if (!fixture) throw new Error(`no replies fixture for ${args.channel} ${args.ts}`);
        return fixture as ConversationsHistoryResponse;
      },
    },
    users: {
      async info(args) {
        calls.usersInfoIds.push(args.user);
        const fixture = (usersFixture as Record<string, unknown>)[args.user];
        if (!fixture) return { ok: false, error: "user_not_found" };
        return fixture as UsersInfoResponse;
      },
    },
  };
  return { client, calls };
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

describe("createSlackSourceWithClient — poll() contract", () => {
  let items: CanonicalItem[];
  let cursor: string;
  let calls: CallLog;

  beforeEach(async () => {
    const fake = makeFakeClient();
    calls = fake.calls;
    const adapter = createSlackSourceWithClient(fake.client, ctx);
    const res = await adapter.poll(null);
    items = res.items;
    cursor = res.cursor;
  });

  it("searches mentions with the owner id, and asks search which DMs moved", () => {
    // `updated` in conversations.list is the last SETTINGS change, so only
    // search can tell which DMs have new messages. The from: query names the
    // threads the owner wrote in, for replies that do not @-tag them
    expect(calls.searchQueries).toEqual([
      "<@U02OWNER> after:2026-07-14",
      // the whole room: Slack notifies for these too
      "@here after:2026-07-14",
      "@channel after:2026-07-14",
      "@everyone after:2026-07-14",
      "from:<@U02OWNER> after:2026-07-14",
      "is:dm after:2026-07-14",
    ]);
  });

  it("reads history only for the DMs search named, over the lookback window", () => {
    expect(calls.historyChannels.sort()).toEqual(["D03RORY", "G05MPIM"]);
    // oldest = lookback boundary in seconds (2026-07-15T12:00:00Z)
    expect(calls.historyOldest).toEqual(["1784116800.000000", "1784116800.000000"]);
  });

  it("resolves user names via users.info exactly once per user (cache)", () => {
    const sorted = [...calls.usersInfoIds].sort();
    expect(sorted).toEqual([
      "U02OWNER",
      "U03HELEN",
      "U04DANE",
      "U05RORY",
      "U07DANA",
      "U08SIMON",
    ]);
  });

  it("returns a JSON cursor with lastSweep and what each DM was read up to", () => {
    const parsed = JSON.parse(cursor) as { lastSweep: number; dmSeen: Record<string, number> };
    expect(parsed.lastSweep).toBe(NOW.getTime());
    // the newest ts per conversation, so the next sweep can skip a quiet DM
    // instead of paying for a history call every 60 seconds
    expect(Object.keys(parsed.dmSeen).sort()).toEqual(["D03RORY", "G05MPIM"]);
    expect(parsed.dmSeen.D03RORY).toBeGreaterThan(0);
  });

  it("groups the sweep into 4 conversation items, newest first, all schema-valid", () => {
    expect(items.map((i) => i.id)).toEqual([
      "slack:D03RORY|chan:1784304000.000250",
      "slack:G05MPIM|chan:1784300400.000100",
      "slack:C0GRO|1784278800.000102",
      "slack:C0GROWTH|1784278800.000123",
    ]);
    for (const item of items) {
      expect(() => CanonicalItemSchema.parse(item)).not.toThrow();
      expect(item.source).toBe("slack");
      expect(item.userId).toBe("user-1");
    }
  });

  it("merges the searched DM mention into the history window (no duplicate item)", () => {
    const dm = items.find((i) => i.id.startsWith("slack:D03RORY|"))!;
    expect(dm.kind).toBe("mention"); // Rory's mention infects the whole window
    expect(dm.title).toBe("DM · Rory");
    expect(dm.sourceMeta.count).toBe(4); // 3 Rory msgs + 1 owner msg, deduped
    expect(dm.from).toEqual({ name: "Rory Lane", externalId: "U05RORY" });
    expect(dm.ts).toBe(1784304600000); // last NON-owner message
    expect(dm.firstTs).toBe(1784304000000);
    // The link opens the message the card is ABOUT: Rory's newest, the same one
    // `ts` above reports. Only the older survey mention arrived from search with a
    // permalink of its own: this one was read from history, so its link is
    // synthesized from the workspace host.
    expect(dm.urls.canonical).toBe(
      "https://acme.slack.com/archives/D03RORY/p1784304600000400",
    );
    expect(dm.sourceMeta.linkV).toBe(1); // lets rows stored earlier take the link
    expect(dm.body.snippet).toBe(
      [
        "Rory: morning!",
        "Rory: did you see the survey answers? @me",
        // the shared files are VISIBLE in the text — the digest and the
        // snippet must know a file exists, not just the words around it
        "Rory: and the help center draft is ready for review, outline attached [file: Help-center-outline.pdf] [file: article-list.png]",
      ].join("\n"),
    );
    expect(dm.body.transcript).toHaveLength(4);
    // chronological: morning! (Rory) / survey mention (Rory) / looking now (owner) / help center (Rory)
    expect(dm.body.transcript![2]).toMatchObject({
      from: "Alex Montgomery",
      me: true,
      text: "looking now",
    });
    // the file_share message carries its files; the tombstoned one is gone
    const withFiles = dm.body.transcript![3];
    expect(withFiles.text).toContain("[file: Help-center-outline.pdf]");
    expect(withFiles.text).toContain("[file: article-list.png]");
    expect(withFiles.files).toEqual([
      {
        name: "Help-center-outline.pdf",
        url: "https://acme.slack.com/files/U05RORY/F0OUTLINE/help-center-outline.pdf",
        privateUrl:
          "https://files.slack.com/files-pri/T02ACME-F0OUTLINE/help-center-outline.pdf",
        mimetype: "application/pdf",
        size: 204800,
      },
      {
        name: "article-list.png",
        url: "https://acme.slack.com/files/U05RORY/F0ARTICLES/article-list.png",
        privateUrl: "https://files.slack.com/files-pri/T02ACME-F0ARTICLES/article-list.png",
        mimetype: "image/png",
        size: 51200,
      },
    ]);
  });

  it("keys the thread mention by its thread root", () => {
    const thread = items.find((i) => i.id === "slack:C0GRO|1784278800.000102")!;
    expect(thread.kind).toBe("mention");
    expect(thread.title).toBe("growth-standup");
    expect(thread.from).toEqual({ name: "Dane Foley", externalId: "U04DANE" });
    expect(thread.ts).toBe(1784282400000);
    expect(thread.urls.canonical).toBe(
      "https://acme.slack.com/archives/C0GRO/p1784282400000203?thread_ts=1784278800.000102&cid=C0GRO",
    );
  });

  it("cleans Slack markup end-to-end (mentions, links, entities)", () => {
    const growth = items.find((i) => i.id === "slack:C0GROWTH|1784278800.000123")!;
    expect(growth.kind).toBe("mention");
    expect(growth.title).toBe("growth");
    expect(growth.from.name).toBe("Helen Lee"); // resolved via users.info
    expect(growth.body.snippet).toBe(
      [
        "Simon: @me from last week: the webinar invites go out today",
        "Simon: webinar is over, 41 people joined and the replay is up",
        "Helen: @Simon great. drafting the recap page now",
        "Helen: Hey @me can you review the webinar recap before EOD? Doc: https://docs.google.com/d/abc",
      ].join("\n"),
    );

    const mpim = items.find((i) => i.id.startsWith("slack:G05MPIM|"))!;
    expect(mpim.kind).toBe("dm");
    expect(mpim.title).toBe("DM · Dana, Simon");
    expect(mpim.sourceMeta.count).toBe(3); // channel_join subtype dropped
    expect(mpim.body.snippet).toContain("& who owns the onboarding checklist now?");
    expect(mpim.sourceMeta.channel).toBe("Group DM");
  });

  /* A search match is ONE message ("@me @user done") with no trace of what it
   * answers. The sweep pulls the messages just before an in-channel mention,
   * and the whole thread for a threaded one. */
  it("fetches the messages before an in-channel mention and groups them into its item", () => {
    expect(calls.contextFetches).toEqual([
      { channel: "C0GROWTH", latest: "1784278800.000123" },
    ]);
    const growth = items.find((i) => i.id === "slack:C0GROWTH|1784278800.000123")!;
    expect(growth.body.transcript!.map((m) => m.text)).toEqual([
      "@me from last week: the webinar invites go out today",
      "webinar is over, 41 people joined and the replay is up",
      "@Simon great. drafting the recap page now",
      "Hey @me can you review the webinar recap before EOD? Doc: https://docs.google.com/d/abc",
    ]);
    expect(growth.firstTs).toBe(1784000000000); // context extends the window back
    expect(growth.ts).toBe(1784278800000); // …but the mention stays the item's ts
  });

  it("an owner-mention OLDER than the sweep window stays context — no resurrected card", () => {
    // the context fixture carries "<@U02OWNER> from last week…" from before
    // the 3-day window; it must ride inside the growth card, never become
    // its own brand-new mention item
    expect(items.some((i) => i.id === "slack:C0GROWTH|1784000000.000099")).toBe(false);
    expect(items).toHaveLength(4);
  });

  it("fetches the whole thread for a threaded mention, so the root ask is on the card", () => {
    expect(calls.repliesFetches).toEqual([{ channel: "C0GRO", ts: "1784278800.000102" }]);
    const thread = items.find((i) => i.id === "slack:C0GRO|1784278800.000102")!;
    expect(thread.body.transcript![0].text).toContain("Writer hire update: budget is approved");
    expect(thread.body.transcript!.at(-1)!.text).toContain("should we hire the help center writer");
  });

  it("resolves non-owner people mentions in text to real first names", () => {
    const growth = items.find((i) => i.id === "slack:C0GROWTH|1784278800.000123")!;
    // <@U08SIMON> became @Simon — not the anonymous "@user"
    expect(growth.body.transcript![2].text).toContain("@Simon great");
    expect(growth.body.transcript![2].text).not.toContain("@user");
  });

  it("tolerates a malformed cursor and still sweeps", async () => {
    const fake = makeFakeClient();
    const adapter = createSlackSourceWithClient(fake.client, ctx);
    const res = await adapter.poll("not-json");
    expect(res.items).toHaveLength(4);
  });
});

describe("createSlackSourceWithClient — backfill() contract", () => {
  it("yields the same grouped items for a since date", async () => {
    const fake = makeFakeClient();
    const adapter = createSlackSourceWithClient(fake.client, ctx);
    const items: CanonicalItem[] = [];
    for await (const item of adapter.backfill(new Date("2026-07-16T00:00:00Z"))) {
      items.push(item);
    }
    expect(items).toHaveLength(4);
    // since 2026-07-16T00:00:00Z = 1784160000 epoch seconds
    expect(calls(fake).historyOldest).toEqual([
      "1784160000.000000",
      "1784160000.000000",
    ]);
  });
});

function calls(fake: { calls: CallLog }): CallLog {
  return fake.calls;
}

describe("createSlackSourceWithClient — construction guards", () => {
  it("throws without owner slackUserId", () => {
    const fake = makeFakeClient();
    const badCtx = {
      ...ctx,
      config: { ...ctx.config, owner: { ...ctx.config.owner, slackUserId: undefined } },
    };
    expect(() => createSlackSourceWithClient(fake.client, badCtx)).toThrow(
      /slackUserId/,
    );
  });
});

/* Lane isolation and pagination. One unreadable DM must not abort the sweep and
 * throw away the mentions already fetched, and conversations past the first
 * page of 200 must be read too. */
describe("createSlackSourceWithClient — resilience", () => {
  const mention = {
    ts: "1784415600.000100",
    user: "U03RORY",
    text: "<@U02OWNER> can you look at this",
    permalink: "https://acme.slack.com/archives/C0GEN/p1784415600000100",
    channel: { id: "C0GEN", name: "general" },
  };

  function client(over: Partial<SlackClientLike>): SlackClientLike {
    return {
      search: {
        async messages() {
          return {
            messages: { matches: [mention] },
          } as unknown as SearchMessagesResponse;
        },
      },
      conversations: {
        async list() {
          return { channels: [] } as unknown as ConversationsListResponse;
        },
        async history() {
          return { messages: [] } as unknown as ConversationsHistoryResponse;
        },
      },
      users: {
        async info() {
          return { ok: true, user: { id: "U03RORY", real_name: "Rory Lane" } } as UsersInfoResponse;
        },
      },
      ...over,
    } as SlackClientLike;
  }

  it("keeps the mentions lane when a DM conversation cannot be read", async () => {
    const c = client({
      conversations: {
        async list() {
          return {
            channels: [{ id: "DBROKEN", is_im: true, updated: NOW.getTime() }],
          } as unknown as ConversationsListResponse;
        },
        async history() {
          throw new Error("channel_not_found");
        },
      },
    });
    const res = await createSlackSourceWithClient(c, ctx).poll(null);
    expect(res.items.length).toBeGreaterThan(0);
    expect(res.items.every((i) => i.source === "slack")).toBe(true);
  });

  it("keeps the DM lane when the mentions search fails", async () => {
    const c = client({
      search: {
        async messages() {
          throw new Error("ratelimited");
        },
      },
      conversations: {
        async list() {
          return {
            channels: [{ id: "D03RORY", is_im: true, updated: NOW.getTime() }],
          } as unknown as ConversationsListResponse;
        },
        async history() {
          return historyRory as unknown as ConversationsHistoryResponse;
        },
      },
    });
    const res = await createSlackSourceWithClient(c, ctx).poll(null);
    expect(res.items.length).toBeGreaterThan(0);
  });

  it("throws when nothing succeeded, so auth failures stay loud", async () => {
    const c = client({
      search: {
        async messages() {
          throw new Error("invalid_auth");
        },
      },
      conversations: {
        async list() {
          return {
            channels: [{ id: "DBROKEN", is_im: true, updated: NOW.getTime() }],
          } as unknown as ConversationsListResponse;
        },
        async history() {
          throw new Error("invalid_auth");
        },
      },
    });
    await expect(createSlackSourceWithClient(c, ctx).poll(null)).rejects.toThrow(
      /invalid_auth/,
    );
  });

  it("pages conversations.list in the no-search fallback instead of reading one page", async () => {
    const cursors: (string | undefined)[] = [];
    const c = client({
      // search unavailable (scope revoked): the sweep falls back to walking the
      // conversation list, and that walk still has to page
      search: {
        async messages() {
          throw new Error("missing_scope");
        },
      },
      conversations: {
        async list(args) {
          cursors.push(args.cursor);
          return (
            args.cursor
              ? { channels: [{ id: "D03RORY", is_im: true, updated: NOW.getTime() }] }
              : {
                  channels: [{ id: "G05MPIM", is_mpim: true, updated: NOW.getTime() }],
                  response_metadata: { next_cursor: "page2" },
                }
          ) as unknown as ConversationsListResponse;
        },
        async history(args) {
          return (args.channel === "D03RORY"
            ? historyRory
            : historyMpim) as unknown as ConversationsHistoryResponse;
        },
      },
    });
    const res = await createSlackSourceWithClient(c, ctx).poll(null);
    expect(cursors).toEqual([undefined, "page2"]);
    // item ids are slack:<channelId>|<rootTs> — both pages contributed
    const channels = new Set(
      res.items.map((i) => i.id.replace(/^slack:/, "").split("|")[0]),
    );
    expect(channels).toContain("G05MPIM"); // page 1
    expect(channels).toContain("D03RORY"); // page 2
  });
});

/* conversations.list needs its own isolation, and a name cache that outlives
 * the sweep must not make a transient failure permanent. */
describe("createSlackSourceWithClient — lane isolation", () => {
  const mention = {
    ts: "1784415600.000100",
    user: "U03RORY",
    text: "<@U02OWNER> can you look at this",
    permalink: "https://acme.slack.com/archives/C0GEN/p1784415600000100",
    channel: { id: "C0GEN", name: "general" },
  };
  const dmMessage = {
    type: "message",
    ts: "1784415600.000200",
    user: "U03RORY",
    text: "ping about the deck",
  };
  const searchOk = {
    async messages() {
      return { messages: { matches: [mention] } } as unknown as SearchMessagesResponse;
    },
  };
  const usersOk = {
    async info() {
      return { ok: true, user: { id: "U03RORY", real_name: "Rory Lane" } } as UsersInfoResponse;
    },
  };

  it("keeps the mentions lane when conversations.list itself fails", async () => {
    const c: SlackClientLike = {
      search: searchOk,
      conversations: {
        async list() {
          throw new Error("missing_scope");
        },
        async history() {
          return { messages: [] } as unknown as ConversationsHistoryResponse;
        },
      },
      users: usersOk,
    };
    const res = await createSlackSourceWithClient(c, ctx).poll(null);
    // the mention was already fetched; a list failure must not discard it
    expect(res.items.map((i) => i.id)).toContain("slack:C0GEN|1784415600.000100");
  });

  it("keeps the conversations from earlier pages when a later page fails", async () => {
    const c: SlackClientLike = {
      // the list walk only runs when search cannot answer
      search: {
        async messages(args) {
          if (args.query.startsWith("is:dm")) throw new Error("missing_scope");
          return searchOk.messages();
        },
      },
      conversations: {
        async list(args) {
          if (args.cursor) throw new Error("internal_error");
          return {
            channels: [{ id: "D03RORY", is_im: true, updated: NOW.getTime() }],
            response_metadata: { next_cursor: "page2" },
          } as unknown as ConversationsListResponse;
        },
        async history() {
          return { messages: [dmMessage] } as unknown as ConversationsHistoryResponse;
        },
      },
      users: usersOk,
    };
    const res = await createSlackSourceWithClient(c, ctx).poll(null);
    const channels = res.items.map((i) => i.id.replace(/^slack:/, "").split("|")[0]);
    expect(channels).toContain("D03RORY"); // page 1 survived
    expect(channels).toContain("C0GEN"); // mentions survived
  });

  /* `updated` is the last time somebody renamed the conversation or changed its
   * topic, not the last message. Filtering DMs on it would hide nearly all of
   * them, so a DM with stale settings and a new message must still surface. */
  it("surfaces a DM whose settings have not changed in a year", async () => {
    const dmFromFelix = {
      type: "message",
      ts: "1784415600.000700",
      user: "U03RORY",
      text: "hey, can you take a look at the budget sheet today?",
    };
    const c: SlackClientLike = {
      search: {
        async messages(args) {
          if (args.query.startsWith("is:dm")) {
            return {
              messages: {
                paging: { pages: 1, page: 1 },
                matches: [
                  { ts: dmFromFelix.ts, user: dmFromFelix.user, channel: { id: "D0QUIET", is_im: true } },
                ],
              },
            } as unknown as SearchMessagesResponse;
          }
          return { messages: { matches: [] } } as unknown as SearchMessagesResponse;
        },
      },
      conversations: {
        async list() {
          // stale settings: last touched a year before the sweep
          return {
            channels: [{ id: "D0QUIET", is_im: true, updated: NOW.getTime() - 365 * 86_400_000 }],
          } as unknown as ConversationsListResponse;
        },
        async history() {
          return { messages: [dmFromFelix] } as unknown as ConversationsHistoryResponse;
        },
      },
      users: usersOk,
    };
    const res = await createSlackSourceWithClient(c, ctx).poll(null);
    const dm = res.items.find((i) => i.id.startsWith("slack:D0QUIET|"));
    expect(dm, "a DM with a message in the window has to produce a card").toBeTruthy();
    expect(dm!.kind).toBe("dm");
    expect(dm!.body.snippet).toContain("budget sheet");
  });

  it("does not turn an app's DM into a card — this lane is for people", async () => {
    const c: SlackClientLike = {
      search: {
        async messages(args) {
          if (args.query.startsWith("is:dm")) {
            return {
              messages: {
                paging: { pages: 1, page: 1 },
                // a Slackbot/app message: no `user`, only a username
                matches: [
                  { ts: "1784415600.000800", username: "GitHub", channel: { id: "D0BOT", is_im: true } },
                ],
              },
            } as unknown as SearchMessagesResponse;
          }
          return { messages: { matches: [] } } as unknown as SearchMessagesResponse;
        },
      },
      conversations: {
        async list() {
          return { channels: [] } as unknown as ConversationsListResponse;
        },
        async history() {
          throw new Error("history should never be called for a bot DM");
        },
      },
      users: usersOk,
    };
    const res = await createSlackSourceWithClient(c, ctx).poll(null);
    expect(res.items).toEqual([]);
  });

  /* The 60-second tick: with nothing new, a sweep must not read any DM history.
   * The cursor remembers where each DM was read to; without it every active
   * conversation would pay for a history request every minute. */
  it("skips the history call for a DM with nothing newer than the last sweep", async () => {
    const msg = {
      type: "message",
      ts: "1784415600.000900",
      user: "U03RORY",
      text: "still the newest thing in here",
    };
    const historyCalls: string[] = [];
    const c: SlackClientLike = {
      search: {
        async messages(args) {
          if (args.query.startsWith("is:dm")) {
            return {
              messages: {
                paging: { pages: 1, page: 1 },
                matches: [{ ts: msg.ts, user: msg.user, channel: { id: "D0QUIET", is_im: true } }],
              },
            } as unknown as SearchMessagesResponse;
          }
          return { messages: { matches: [] } } as unknown as SearchMessagesResponse;
        },
      },
      conversations: {
        async list() {
          return { channels: [] } as unknown as ConversationsListResponse;
        },
        async history(args) {
          historyCalls.push(args.channel);
          return { messages: [msg] } as unknown as ConversationsHistoryResponse;
        },
      },
      users: usersOk,
    };
    const src = createSlackSourceWithClient(c, ctx);

    const first = await src.poll(null);
    expect(historyCalls).toEqual(["D0QUIET"]);
    expect(first.items.length).toBe(1);

    // same newest message, so the second sweep reads nothing
    const second = await src.poll(first.cursor);
    expect(historyCalls).toEqual(["D0QUIET"]);
    expect(second.items).toEqual([]);

    // a NEW message in the same conversation is picked up again
    const c2 = {
      ...c,
      search: {
        async messages(args: { query: string }) {
          if (args.query.startsWith("is:dm")) {
            return {
              messages: {
                paging: { pages: 1, page: 1 },
                matches: [
                  { ts: "1784415900.000100", user: "U03RORY", channel: { id: "D0QUIET", is_im: true } },
                ],
              },
            } as unknown as SearchMessagesResponse;
          }
          return { messages: { matches: [] } } as unknown as SearchMessagesResponse;
        },
      },
    } as SlackClientLike;
    await createSlackSourceWithClient(c2, ctx).poll(second.cursor);
    expect(historyCalls).toEqual(["D0QUIET", "D0QUIET"]);
  });

  /* Reading a conversation in Slack produces NO new messages, so the next sweep
   * skips its history. Its read cursor must still be fetched, or the card could
   * never auto-resolve: a quiet conversation is exactly the one whose cursor
   * matters. */
  it("still fetches the read cursor for a DM whose history was skipped", async () => {
    const msg = {
      type: "message",
      ts: "1784415600.000900",
      user: "U03RORY",
      text: "the ask the owner later reads in Slack",
    };
    const infoCalls: string[] = [];
    // the Slack read cursor sits PAST the message: the owner read it there
    const c: SlackClientLike = {
      search: {
        async messages(args) {
          if (args.query.startsWith("is:dm")) {
            return {
              messages: {
                paging: { pages: 1, page: 1 },
                matches: [{ ts: msg.ts, user: msg.user, channel: { id: "D0READ", is_im: true } }],
              },
            } as unknown as SearchMessagesResponse;
          }
          return { messages: { matches: [] } } as unknown as SearchMessagesResponse;
        },
      },
      conversations: {
        async list() {
          return { channels: [] } as unknown as ConversationsListResponse;
        },
        async history() {
          return { messages: [msg] } as unknown as ConversationsHistoryResponse;
        },
        async info(args) {
          infoCalls.push(args.channel);
          return { ok: true, channel: { id: args.channel, last_read: "1784415700.000000" } };
        },
      },
      users: usersOk,
    };
    const src = createSlackSourceWithClient(c, ctx);
    const first = await src.poll(null);
    expect(first.readMarks).toEqual([{ channel: "D0READ", lastReadTs: 1784415700000 }]);

    // second sweep: nothing new, history skipped. The cursor must STILL come
    // back, because this is the sweep that clears the card read in Slack
    infoCalls.length = 0;
    const second = await src.poll(first.cursor);
    expect(second.items).toEqual([]); // dmSeen did its job
    expect(infoCalls).toEqual(["D0READ"]); // and the cursor was still asked for
    expect(second.readMarks).toEqual([{ channel: "D0READ", lastReadTs: 1784415700000 }]);
  });

  /* The skip cursor may advance only AFTER the history read. Otherwise one
   * transient failure (a 429) marks the conversation seen, and its messages are
   * lost until somebody writes there again. */
  it("does not advance dmSeen past a conversation whose history read failed", async () => {
    const msg = { type: "message", ts: "1784415600.000500", user: "U03RORY", text: "lost?" };
    let failFirst = true;
    const historyCalls: string[] = [];
    const c: SlackClientLike = {
      search: {
        async messages(args) {
          if (args.query.startsWith("is:dm")) {
            return {
              messages: {
                paging: { pages: 1, page: 1 },
                matches: [{ ts: msg.ts, user: msg.user, channel: { id: "D0FLAKY", is_im: true } }],
              },
            } as unknown as SearchMessagesResponse;
          }
          return { messages: { matches: [] } } as unknown as SearchMessagesResponse;
        },
      },
      conversations: {
        async list() {
          return { channels: [] } as unknown as ConversationsListResponse;
        },
        async history(args) {
          historyCalls.push(args.channel);
          if (failFirst) {
            failFirst = false;
            throw new Error("ratelimited");
          }
          return { messages: [msg] } as unknown as ConversationsHistoryResponse;
        },
      },
      users: usersOk,
    };
    const src = createSlackSourceWithClient(c, ctx);
    const first = await src.poll(null); // history fails -> nothing ingested
    expect(first.items).toEqual([]);
    // the conversation was NOT marked seen, so the next sweep retries it
    const second = await src.poll(first.cursor);
    expect(historyCalls).toEqual(["D0FLAKY", "D0FLAKY"]);
    expect(second.items).toHaveLength(1); // the message arrived after the retry
  });

  it("still throws when the list AND the search both fail", async () => {
    const c: SlackClientLike = {
      search: {
        async messages() {
          throw new Error("invalid_auth");
        },
      },
      conversations: {
        async list() {
          throw new Error("invalid_auth");
        },
        async history() {
          return { messages: [] } as unknown as ConversationsHistoryResponse;
        },
      },
      users: usersOk,
    };
    await expect(createSlackSourceWithClient(c, ctx).poll(null)).rejects.toThrow(/invalid_auth/);
  });

  /* The name cache outlives the sweep (names change almost never and the client
   * sweeps every 60s). That makes failure handling delicate in both directions:
   * never evicting pins the raw user id as someone's name forever, while
   * evicting immediately turns a permanent failure into one API call per
   * message. So: serve the fallback from cache, retry after a cooldown. */
  it("serves a failed name lookup from cache, then retries after the cooldown", async () => {
    let calls = 0;
    const c: SlackClientLike = {
      search: {
        async messages(args) {
          // no mentions; the DM search is unavailable, so the fallback list walk
          // is what surfaces the conversation whose author cannot be named
          if (args.query.startsWith("is:dm")) throw new Error("missing_scope");
          return { messages: { matches: [] } } as unknown as SearchMessagesResponse;
        },
      },
      conversations: {
        async list() {
          return {
            channels: [{ id: "D03RORY", is_im: true, updated: NOW.getTime() }],
          } as unknown as ConversationsListResponse;
        },
        async history() {
          return { messages: [dmMessage, { ...dmMessage, ts: "1784415600.000300" }] } as unknown as ConversationsHistoryResponse;
        },
      },
      users: {
        async info() {
          calls++;
          if (calls === 1) throw new Error("ratelimited");
          return { ok: true, user: { id: "U03RORY", real_name: "Rory Lane" } } as UsersInfoResponse;
        },
      },
    };
    const src = createSlackSourceWithClient(c, ctx);
    await src.poll(null); // lookup fails once; the 2nd message reuses the cache
    await src.poll(null); // still inside the cooldown -> no new call
    expect(calls).toBe(1);

    vi.setSystemTime(new Date(NOW.getTime() + 6 * 60_000)); // past the cooldown
    try {
      const later = await src.poll(null);
      expect(calls).toBe(2);
      expect(later.items[0]?.from.name).toBe("Rory Lane");
    } finally {
      vi.setSystemTime(NOW);
    }
  });
});

/* A DM read from history carries no permalink of its own. The archive link is
 * derivable from the workspace host, and the host is worth one API call per
 * workspace: not one per sweep, and never one per message. */
describe("createSlackSourceWithClient — message links", () => {
  const dmMessage = {
    type: "message",
    ts: "1784415600.000200",
    user: "U05RORY",
    text: "can you look at the outline today?",
  };

  function dmOnlyClient(
    over: Partial<SlackClientLike> = {},
    ts: string = dmMessage.ts,
  ): {
    client: SlackClientLike;
    authCalls: () => number;
  } {
    const msg = { ...dmMessage, ts };
    let authCalls = 0;
    const client: SlackClientLike = {
      search: {
        async messages(args) {
          // no mentions anywhere: nothing in this sweep arrives with a permalink
          if (args.query.startsWith("is:dm")) {
            return {
              messages: {
                paging: { pages: 1, page: 1 },
                matches: [
                  { ts: msg.ts, user: msg.user, channel: { id: "D03RORY", is_im: true } },
                ],
              },
            } as unknown as SearchMessagesResponse;
          }
          return { messages: { matches: [] } } as unknown as SearchMessagesResponse;
        },
      },
      conversations: {
        async list() {
          return { channels: [] } as unknown as ConversationsListResponse;
        },
        async history() {
          return { messages: [msg] } as unknown as ConversationsHistoryResponse;
        },
      },
      users: {
        async info() {
          return { ok: true, user: { id: "U05RORY", real_name: "Rory Lane" } } as UsersInfoResponse;
        },
      },
      auth: {
        async test() {
          authCalls++;
          return { url: "https://acme.slack.com/" };
        },
      },
      ...over,
    };
    return { client, authCalls: () => authCalls };
  }

  it("builds the link from the workspace host auth.test reports", async () => {
    const { client, authCalls } = dmOnlyClient();
    const res = await createSlackSourceWithClient(client, ctx).poll(null);
    expect(res.items[0]!.urls.canonical).toBe(
      "https://acme.slack.com/archives/D03RORY/p1784415600000200",
    );
    expect(authCalls()).toBe(1); // once for the whole sweep, not per message
  });

  it("carries the host in the cursor, so later sweeps ask nobody", async () => {
    const first = dmOnlyClient();
    const res = await createSlackSourceWithClient(first.client, ctx).poll(null);
    expect(JSON.parse(res.cursor!).teamHost).toBe("https://acme.slack.com");

    // a NEWER message, or the cursor's dmSeen would skip the history call and
    // there would be nothing to link
    const second = dmOnlyClient({}, "1784415900.000300");
    const again = await createSlackSourceWithClient(second.client, ctx).poll(res.cursor!);
    expect(second.authCalls()).toBe(0);
    expect(again.items[0]!.urls.canonical).toBe(
      "https://acme.slack.com/archives/D03RORY/p1784415900000300",
    );
  });

  it("still produces the card when the host is unknowable", async () => {
    // auth.test missing (an older client) AND no permalink to learn from
    const { client } = dmOnlyClient();
    delete (client as { auth?: unknown }).auth;
    const res = await createSlackSourceWithClient(client, ctx).poll(null);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]!.urls.canonical).toBe("https://app.slack.com");
    expect(res.items[0]!.sourceMeta.linkV).toBeUndefined();
  });

  it("survives a failing auth.test", async () => {
    const { client } = dmOnlyClient({
      auth: {
        async test() {
          throw new Error("invalid_auth");
        },
      },
    });
    const res = await createSlackSourceWithClient(client, ctx).poll(null);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]!.urls.canonical).toBe("https://app.slack.com");
    expect(JSON.parse(res.cursor!).teamHost).toBeUndefined();
  });

  it("prefers a permalink already in the sweep over an API call", async () => {
    const { client, authCalls } = dmOnlyClient({
      search: {
        async messages(args) {
          if (args.query.startsWith("is:dm")) {
            return {
              messages: {
                paging: { pages: 1, page: 1 },
                matches: [
                  { ts: dmMessage.ts, user: dmMessage.user, channel: { id: "D03RORY", is_im: true } },
                ],
              },
            } as unknown as SearchMessagesResponse;
          }
          return {
            messages: {
              matches: [
                {
                  ts: "1784415000.000100",
                  user: "U05RORY",
                  text: "<@U02OWNER> ping",
                  permalink: "https://acme.slack.com/archives/C0GEN/p1784415000000100",
                  channel: { id: "C0GEN", name: "general" },
                },
              ],
            },
          } as unknown as SearchMessagesResponse;
        },
      },
    });
    const res = await createSlackSourceWithClient(client, ctx).poll(null);
    expect(authCalls()).toBe(0);
    const dm = res.items.find((i) => i.id.startsWith("slack:D03RORY"))!;
    expect(dm.urls.canonical).toBe("https://acme.slack.com/archives/D03RORY/p1784415600000200");
  });

  it("reads every conversation once after a parsing change, then goes cheap again", async () => {
    /* dmSeen and rewriting stored cards fight: skipping the history call for a
     * quiet conversation is what makes the 60s sweep cheap, but a conversation
     * that is skipped never gets regrouped, so its stored card keeps whatever it
     * had. A cursor from before a parsing change must be read in full once.
     *
     * The assertion is deliberately version-AGNOSTIC: it pins the behaviour
     * (one full pass, then cheap again), not the number, so the next bump does
     * not have to edit this test. */
    const stale = JSON.stringify({
      lastSweep: NOW.getTime(),
      // "already read up to here, nothing newer"
      dmSeen: { D03RORY: Math.round(parseFloat(dmMessage.ts) * 1000) },
      teamHost: "https://acme.slack.com",
      linkV: 0,
    });
    const first = dmOnlyClient();
    const res = await createSlackSourceWithClient(first.client, ctx).poll(stale);
    // read anyway, and the card comes back with a real link
    expect(res.items).toHaveLength(1);
    expect(res.items[0]!.urls.canonical).toBe(
      "https://acme.slack.com/archives/D03RORY/p1784415600000200",
    );
    const cursor = JSON.parse(res.cursor!) as { linkV?: number };
    expect(cursor.linkV).toBeGreaterThan(0);

    // and the very next sweep is back to skipping it
    const second = dmOnlyClient();
    const again = await createSlackSourceWithClient(second.client, ctx).poll(res.cursor!);
    expect(again.items).toHaveLength(0);
  });

  it("ignores a stored host that can no longer anchor a message", async () => {
    const { client, authCalls } = dmOnlyClient();
    const res = await createSlackSourceWithClient(client, ctx).poll(
      JSON.stringify({ lastSweep: NOW.getTime(), teamHost: "https://app.slack.com" }),
    );
    expect(authCalls()).toBe(1);
    expect(res.items[0]!.urls.canonical).toBe(
      "https://acme.slack.com/archives/D03RORY/p1784415600000200",
    );
  });
});

/* Screen recordings are how teammates explain a bug, and a link out to Slack is
 * not watching it. These are the shapes Slack sends for a video, and what the
 * card needs from each to play it. */
describe("createSlackSourceWithClient — shared video", () => {
  async function shareFile(file: Record<string, unknown>) {
    const client: SlackClientLike = {
      search: {
        async messages(args) {
          if (args.query.startsWith("is:dm")) {
            return {
              messages: {
                paging: { pages: 1, page: 1 },
                matches: [
                  {
                    ts: "1784415600.000200",
                    user: "U05RORY",
                    channel: { id: "D03RORY", is_im: true },
                  },
                ],
              },
            } as unknown as SearchMessagesResponse;
          }
          return { messages: { matches: [] } } as unknown as SearchMessagesResponse;
        },
      },
      conversations: {
        async list() {
          return { channels: [] } as unknown as ConversationsListResponse;
        },
        async history() {
          return {
            messages: [
              {
                type: "message",
                subtype: "file_share",
                ts: "1784415600.000200",
                user: "U05RORY",
                text: "here's the signup form breaking",
                files: [file],
              },
            ],
          } as unknown as ConversationsHistoryResponse;
        },
      },
      users: {
        async info() {
          return { ok: true, user: { id: "U05RORY", real_name: "Rory Lane" } } as UsersInfoResponse;
        },
      },
    };
    const res = await createSlackSourceWithClient(client, ctx).poll(null);
    return (res.items[0]!.body.transcript ?? []).flatMap((m) => m.files ?? [])[0];
  }

  it("prefers Slack's transcode for a .mov, which Chrome may refuse to decode", async () => {
    const f = await shareFile({
      id: "F0CLIP",
      name: "form-bug.mov",
      mimetype: "video/quicktime",
      size: 8_400_000,
      url_private: "https://files.slack.com/files-pri/T02ACME-F0CLIP/form-bug.mov",
      mp4: "https://files.slack.com/files-tmb/T02ACME-F0CLIP/form-bug.mp4",
      thumb_video: "https://files.slack.com/files-tmb/T02ACME-F0CLIP/form-bug_thumb.png",
      permalink: "https://acme.slack.com/files/U05RORY/F0CLIP/form-bug.mov",
    });
    // the H.264 transcode, not the QuickTime original
    expect(f?.videoUrl).toBe("https://files.slack.com/files-tmb/T02ACME-F0CLIP/form-bug.mp4");
    // and the poster frame, so there is something to see before playback
    expect(f?.thumbUrl).toBe(
      "https://files.slack.com/files-tmb/T02ACME-F0CLIP/form-bug_thumb.png",
    );
    expect(f?.size).toBe(8_400_000);
  });

  it("plays a plain mp4 upload Slack never re-encoded", async () => {
    const f = await shareFile({
      id: "F0MP4",
      name: "demo.mp4",
      mimetype: "video/mp4",
      url_private: "https://files.slack.com/files-pri/T02ACME-F0MP4/demo.mp4",
      permalink: "https://acme.slack.com/files/U05RORY/F0MP4/demo.mp4",
    });
    expect(f?.videoUrl).toBe("https://files.slack.com/files-pri/T02ACME-F0MP4/demo.mp4");
    expect(f?.thumbUrl).toBeUndefined();
  });

  it("uses a real thumbnail as the poster when Slack made one", async () => {
    const f = await shareFile({
      id: "F0BOTH",
      name: "walkthrough.mp4",
      mimetype: "video/mp4",
      url_private: "https://files.slack.com/files-pri/T02ACME-F0BOTH/walkthrough.mp4",
      thumb_720: "https://files.slack.com/files-tmb/T02ACME-F0BOTH/walkthrough_720.png",
      thumb_video: "https://files.slack.com/files-tmb/T02ACME-F0BOTH/walkthrough_thumb.png",
      permalink: "https://acme.slack.com/files/U05RORY/F0BOTH/walkthrough.mp4",
    });
    // biggest thumb wins; thumb_video is the fallback for a clip that has none
    expect(f?.thumbUrl).toBe(
      "https://files.slack.com/files-tmb/T02ACME-F0BOTH/walkthrough_720.png",
    );
  });

  it("leaves videoUrl off anything that is not a video", async () => {
    const f = await shareFile({
      id: "F0PDF",
      name: "outline.pdf",
      mimetype: "application/pdf",
      url_private: "https://files.slack.com/files-pri/T02ACME-F0PDF/outline.pdf",
      permalink: "https://acme.slack.com/files/U05RORY/F0PDF/outline.pdf",
    });
    expect(f?.videoUrl).toBeUndefined();
  });

  it("keeps an audio note a document — the card has no player for it", async () => {
    const f = await shareFile({
      id: "F0VOICE",
      name: "voice-memo.m4a",
      mimetype: "audio/mp4",
      url_private: "https://files.slack.com/files-pri/T02ACME-F0VOICE/voice-memo.m4a",
      permalink: "https://acme.slack.com/files/U05RORY/F0VOICE/voice-memo.m4a",
    });
    expect(f?.videoUrl).toBeUndefined();
  });
});

describe("createSlackSourceWithClient — display-name cache across sweeps", () => {
  it("resolves each author once, reports the names, and skips users.info when seeded", async () => {
    const first = makeFakeClient();
    let learned: Record<string, string> = {};
    const a = createSlackSourceWithClient(first.client, ctx, {
      onNamesLearned: (names) => {
        learned = names;
      },
    });
    await a.poll(null);
    // one lookup per distinct author, and the resolved names come back out
    const distinct = new Set(first.calls.usersInfoIds);
    expect(distinct.size).toBe(first.calls.usersInfoIds.length);
    expect(Object.keys(learned).length).toBeGreaterThan(0);

    // a second sweep seeded with those names asks Slack for nobody
    const second = makeFakeClient();
    const b = createSlackSourceWithClient(second.client, ctx, { nameSeed: learned });
    const res = await b.poll(null);
    expect(second.calls.usersInfoIds).toEqual([]);
    // and the cards still carry real names, not raw ids
    const names = res.items.flatMap((i) => (i.body.transcript ?? []).map((m) => m.from));
    expect(names.some((n) => /^U[0-9A-Z]+$/.test(n))).toBe(false);
  });
});

/* ============================================================
 * Forwarded messages and other "the words are not in .text" cases.
 *
 * Slack posts a message forwarded into a DM with text: "" and the original in
 * attachments[0]. Read by `text` alone, the card would say the DM is blank.
 * ============================================================ */

const FORWARD_BODY =
  "I found an open source booking widget that uses plain web components as its " +
  "base for demo calls, and might make a good addition to our site.";

/** The shape Slack returns for a forwarded message. */
function forwardedMessage(over: Record<string, unknown> = {}) {
  return {
    type: "message",
    ts: "1786400400.000200",
    user: "U05RORY",
    text: "",
    attachments: [
      {
        author_name: "Theo Park",
        author_id: "U0EXAMPLE02",
        text: FORWARD_BODY,
        ts: "1786399800.000100",
        channel_id: "C0EXAMPLE02",
        channel_name: "eng",
        is_msg_unfurl: true,
        fallback: "[August 10th, 2026 10:10 PM] theo: " + FORWARD_BODY,
        permalink: "https://acme.slack.com/archives/C0EXAMPLE02/p1786399800000100",
      },
    ],
    ...over,
  };
}

function dmClientWith(message: Record<string, unknown>): SlackClientLike {
  return {
    search: {
      async messages(args) {
        if (args.query.startsWith("is:dm")) {
          return {
            messages: {
              paging: { pages: 1, page: 1 },
              matches: [
                { ts: message.ts, user: message.user, channel: { id: "D03RORY", is_im: true } },
              ],
            },
          } as unknown as SearchMessagesResponse;
        }
        return { messages: { matches: [] } } as unknown as SearchMessagesResponse;
      },
    },
    conversations: {
      async list() {
        return { channels: [] } as unknown as ConversationsListResponse;
      },
      async history() {
        return { messages: [message] } as unknown as ConversationsHistoryResponse;
      },
    },
    users: {
      async info() {
        return { ok: true, user: { id: "U05RORY", real_name: "Rory Lane" } } as UsersInfoResponse;
      },
    },
  };
}

async function pollText(message: Record<string, unknown>) {
  const res = await createSlackSourceWithClient(dmClientWith(message), ctx).poll(null);
  const item = res.items[0];
  return {
    item,
    text: (item?.body.transcript ?? []).map((m) => m.text).join("\n"),
    snippet: item?.body.snippet ?? "",
  };
}

describe("createSlackSourceWithClient — a forwarded message is not a blank one", () => {
  it("carries the forwarded words, the author, and the channel it came from", async () => {
    const { item, text, snippet } = await pollText(forwardedMessage());
    expect(item).toBeDefined();
    expect(text).toContain(FORWARD_BODY);
    expect(text).toContain("Theo Park");
    expect(text).toContain("#eng");
    // the snippet is what the queue shows: more than just "rory: "
    expect(snippet.replace(/^\w+:\s*/, "").trim().length).toBeGreaterThan(20);
  });

  it("keeps the forwarder's own note above the quote", async () => {
    const { text } = await pollText(
      forwardedMessage({ text: "worth a look for the roadmap" }),
    );
    expect(text).toContain("worth a look for the roadmap");
    expect(text).toContain(FORWARD_BODY);
    expect(text.indexOf("worth a look")).toBeLessThan(text.indexOf(FORWARD_BODY));
  });

  /* A forward of a thread where the owner was mentioned must not read as a
   * fresh mention of them: that would spawn a card for somebody else's old
   * conversation. */
  it("does not treat a mention inside forwarded content as a mention of the owner", async () => {
    const { item } = await pollText(
      forwardedMessage({
        attachments: [
          {
            author_name: "Theo Park",
            channel_name: "eng",
            text: "<@U02OWNER> what do you think about the widget?",
          },
        ],
      }),
    );
    // the flag lives on the grouped KIND, not in sourceMeta
    expect(item?.kind).toBe("dm");
  });

  /* The same rule in the mentions LANE: mentionsOwner comes from the raw text,
   * not the COMPOSED one (raw + forwarded quote). Otherwise a search hit whose
   * only owner-mention sits inside a forwarded old thread becomes a fresh,
   * mute-immune mention card. */
  it("a forwarded owner-mention arriving via search is not a fresh mention", async () => {
    const message = forwardedMessage({
      user: "U05RORY",
      text: "fyi",
      attachments: [
        {
          author_name: "Theo Park",
          channel_name: "eng",
          text: "<@U02OWNER> what do you think about the widget?",
        },
      ],
    });
    const client: SlackClientLike = {
      search: {
        async messages(args) {
          if (args.query.startsWith("is:dm")) {
            return { messages: { matches: [] } } as unknown as SearchMessagesResponse;
          }
          // Slack search indexes attachment text, so the hit itself is real
          return {
            messages: {
              paging: { pages: 1, page: 1 },
              matches: [
                {
                  ...message,
                  channel: { id: "C0GROWTH2", name: "growth", is_im: false },
                  permalink: "https://acme.slack.com/archives/C0GROWTH2/p1786400400000200",
                },
              ],
            },
          } as unknown as SearchMessagesResponse;
        },
      },
      conversations: {
        async list() {
          return { channels: [] } as unknown as ConversationsListResponse;
        },
        async history() {
          return { messages: [] } as unknown as ConversationsHistoryResponse;
        },
      },
      users: {
        async info() {
          return { ok: true, user: { id: "U05RORY", real_name: "Rory Lane" } } as UsersInfoResponse;
        },
      },
    };
    const res = await createSlackSourceWithClient(client, ctx).poll(null);
    const hit = res.items.find((i) => i.id.includes("C0GROWTH2"));
    // the forwarded body still reads on the card; only the KIND must not lie
    expect(hit?.kind).not.toBe("mention");
    if (hit) expect(hit.body.snippet).toContain("widget");
  });

  it("reads a message that exists only as blocks (app posts, newer composer)", async () => {
    const { text } = await pollText({
      type: "message",
      ts: "1786400400.000200",
      user: "U05RORY",
      text: "",
      blocks: [
        {
          type: "rich_text",
          elements: [
            {
              type: "rich_text_section",
              elements: [
                { type: "text", text: "Deploy finished — " },
                { type: "link", url: "https://acme.example/build/91", text: "build 91" },
                { type: "text", text: " is live" },
              ],
            },
          ],
        },
      ],
    });
    expect(text).toContain("Deploy finished — build 91 is live");
  });

  it("falls back to an unfurl only when the message says nothing itself", async () => {
    const unfurl = {
      title: "Loom | Booking widget walkthrough",
      text: "A 4 minute walkthrough of the prototype.",
      service_name: "Loom",
    };
    // message with its own words: the unfurl is decoration, not content
    const spoken = await pollText({
      type: "message",
      ts: "1786400400.000200",
      user: "U05RORY",
      text: "have a look at this https://www.loom.com/share/example",
      attachments: [unfurl],
    });
    expect(spoken.text).toContain("have a look at this");
    expect(spoken.text).not.toContain("4 minute walkthrough");

    // bare link: the unfurl is all there is to show
    const bare = await pollText({
      type: "message",
      ts: "1786400400.000200",
      user: "U05RORY",
      text: "",
      attachments: [unfurl],
    });
    expect(bare.text).toContain("Booking widget walkthrough");
  });
});
