import { describe, expect, it } from "vitest";
import { contentHash } from "@mission-control/core";
import { groupSlackMessages, type NormalizedSlackMsg } from "../src/grouping";

const OWNER = "U02OWNER";
const OPTS = { ownerSlackId: OWNER, userId: "user-1" };

const _HOUR = 3_600_000;
/** base epoch seconds — an arbitrary fixed point; grouping is pure in tsMs */
const BASE = 1_784_200_000;

function mk(over: Partial<NormalizedSlackMsg> & { ts: string }): NormalizedSlackMsg {
  return {
    channelId: "C1",
    channelName: "growth",
    channelType: "channel",
    threadTs: null,
    tsMs: Math.round(parseFloat(over.ts) * 1000),
    userId: "U03HELEN",
    userName: "Helen Lee",
    text: "hello",
    mentionsOwner: false,
    ...over,
  };
}

function secs(offsetSec: number): string {
  return (BASE + offsetSec).toFixed(6);
}

describe("groupSlackMessages — thread grouping", () => {
  it("groups an entire threaded conversation into ONE item", () => {
    const root = secs(0);
    const msgs = [
      mk({ ts: secs(0), threadTs: root, userId: "U03HELEN", userName: "Helen Lee", text: "kicking off the thread" }),
      mk({ ts: secs(60), threadTs: root, userId: OWNER, userName: "Alex Montgomery", text: "on it" }),
      mk({ ts: secs(120), threadTs: root, userId: "U04DANE", userName: "Dane Foley", text: "adding context" }),
      mk({ ts: secs(180), threadTs: root, userId: "U03HELEN", userName: "Helen Lee", text: "final ask" }),
    ];
    const items = groupSlackMessages(msgs, OPTS);
    expect(items).toHaveLength(1);
    expect(items[0]!.id).toBe(`slack:C1|${root}`);
    expect(items[0]!.sourceMeta.count).toBe(4);
  });

  it("keeps separate threads in the same channel as separate items", () => {
    const msgs = [
      mk({ ts: secs(0), threadTs: secs(0), text: "thread A" }),
      mk({ ts: secs(60), threadTs: secs(60), text: "thread B" }),
    ];
    expect(groupSlackMessages(msgs, OPTS)).toHaveLength(2);
  });

  it("drops a thread with only owner messages", () => {
    const root = secs(0);
    const msgs = [
      mk({ ts: secs(0), threadTs: root, userId: OWNER, userName: "Alex Montgomery" }),
      mk({ ts: secs(60), threadTs: root, userId: OWNER, userName: "Alex Montgomery" }),
    ];
    expect(groupSlackMessages(msgs, OPTS)).toHaveLength(0);
  });
});

describe("groupSlackMessages — DM rolling windows", () => {
  it("splits 12 DM messages over 3 days with >8h gaps into window items, never 12", () => {
    const msgs: NormalizedSlackMsg[] = [];
    const dayStarts = [0, 24 * 3600, 48 * 3600]; // 24h apart => 21h+ gaps
    for (const day of dayStarts) {
      for (let i = 0; i < 4; i++) {
        const even = i % 2 === 0;
        msgs.push(
          mk({
            channelId: "D1",
            channelName: "DM",
            channelType: "im",
            ts: secs(day + i * 600),
            userId: even ? "U05RORY" : OWNER,
            userName: even ? "Rory Lane" : "Alex Montgomery",
            text: `msg day@${day} #${i}`,
          }),
        );
      }
    }
    const items = groupSlackMessages(msgs, OPTS);
    expect(items).toHaveLength(3);
    // ids append the window start ts under the channel prefix
    const ids = items.map((i) => i.id).sort();
    expect(ids).toEqual(
      dayStarts.map((d) => `slack:D1|chan:${secs(d)}`).sort(),
    );
    for (const item of items) expect(item.sourceMeta.count).toBe(4);
  });

  it("keeps messages within the gap in one item and honors a custom dmGapHours", () => {
    const msgs = [
      mk({ channelId: "D1", channelType: "im", channelName: "DM", ts: secs(0), userId: "U05RORY", userName: "Rory Lane" }),
      mk({ channelId: "D1", channelType: "im", channelName: "DM", ts: secs(7 * 3600), userId: "U05RORY", userName: "Rory Lane" }),
    ];
    // default 8h gap: 7h apart -> one item
    expect(groupSlackMessages(msgs, OPTS)).toHaveLength(1);
    // 2h gap option: 7h apart -> two items
    expect(groupSlackMessages(msgs, { ...OPTS, dmGapHours: 2 })).toHaveLength(2);
  });

  it("drops a DM window where only the owner spoke", () => {
    const msgs = [
      mk({ channelId: "D1", channelType: "im", channelName: "DM", ts: secs(0), userId: OWNER, userName: "Alex Montgomery" }),
      mk({ channelId: "D1", channelType: "im", channelName: "DM", ts: secs(60), userId: OWNER, userName: "Alex Montgomery" }),
    ];
    expect(groupSlackMessages(msgs, OPTS)).toHaveLength(0);
  });

  it("never emits one item per message for a busy same-window DM", () => {
    const msgs = Array.from({ length: 9 }, (_, i) =>
      mk({
        channelId: "D1",
        channelType: "im",
        channelName: "DM",
        ts: secs(i * 300),
        userId: i % 2 === 0 ? "U05RORY" : OWNER,
        userName: i % 2 === 0 ? "Rory Lane" : "Alex Montgomery",
      }),
    );
    const items = groupSlackMessages(msgs, OPTS);
    expect(items).toHaveLength(1);
    expect(items[0]!.sourceMeta.count).toBe(9);
  });
});

describe("groupSlackMessages — kind + mention semantics", () => {
  it("marks the whole group as mention when ANY non-owner message mentions the owner", () => {
    const msgs = [
      mk({ channelId: "D1", channelType: "im", channelName: "DM", ts: secs(0), userId: "U05RORY", userName: "Rory Lane" }),
      mk({ channelId: "D1", channelType: "im", channelName: "DM", ts: secs(60), userId: "U05RORY", userName: "Rory Lane", mentionsOwner: true }),
      mk({ channelId: "D1", channelType: "im", channelName: "DM", ts: secs(120), userId: OWNER, userName: "Alex Montgomery" }),
    ];
    expect(groupSlackMessages(msgs, OPTS)[0]!.kind).toBe("mention");
  });

  it("ignores the owner's own mentions for kind", () => {
    const msgs = [
      mk({ channelId: "D1", channelType: "im", channelName: "DM", ts: secs(0), userId: "U05RORY", userName: "Rory Lane" }),
      mk({ channelId: "D1", channelType: "im", channelName: "DM", ts: secs(60), userId: OWNER, userName: "Alex Montgomery", mentionsOwner: true }),
    ];
    expect(groupSlackMessages(msgs, OPTS)[0]!.kind).toBe("dm");
  });

  it("uses dm for im/mpim and channel for channels when no mention", () => {
    const msgs = [
      mk({ channelId: "G1", channelType: "mpim", channelName: "Group DM", ts: secs(0), userId: "U07DANA", userName: "Dana Meyer" }),
      mk({ channelId: "C1", channelType: "channel", channelName: "growth", ts: secs(60) }),
    ];
    const items = groupSlackMessages(msgs, OPTS);
    expect(items.find((i) => i.id.startsWith("slack:G1|"))!.kind).toBe("dm");
    expect(items.find((i) => i.id.startsWith("slack:C1|"))!.kind).toBe("channel");
  });

  it("merges duplicate (channel, ts) messages and ORs the mention flag", () => {
    const ts = secs(0);
    const msgs = [
      mk({ channelId: "D1", channelType: "im", channelName: "DM", ts, userId: "U05RORY", userName: "Rory Lane", mentionsOwner: true, permalink: "https://acme.slack.com/archives/D1/p1" }),
      mk({ channelId: "D1", channelType: "im", channelName: "DM", ts, userId: "U05RORY", userName: "Rory Lane", mentionsOwner: false }),
    ];
    const items = groupSlackMessages(msgs, OPTS);
    expect(items).toHaveLength(1);
    expect(items[0]!.sourceMeta.count).toBe(1);
    expect(items[0]!.kind).toBe("mention");
    expect(items[0]!.urls.canonical).toBe("https://acme.slack.com/archives/D1/p1");
  });
});

describe("groupSlackMessages — item fields", () => {
  const root = secs(0);
  const thread = [
    mk({ ts: secs(0), threadTs: root, userId: "U03HELEN", userName: "Helen Lee", text: "first ask" }),
    mk({ ts: secs(60), threadTs: root, userId: "U04DANE", userName: "Dane Foley", text: "second point", permalink: "https://acme.slack.com/archives/C1/p2" }),
    mk({ ts: secs(120), threadTs: root, userId: OWNER, userName: "Alex Montgomery", text: "my reply" }),
    mk({ ts: secs(180), threadTs: root, userId: "U03HELEN", userName: "Helen Lee", text: "latest non-owner message" }),
    mk({ ts: secs(240), threadTs: root, userId: OWNER, userName: "Alex Montgomery", text: "owner has the last word" }),
  ];

  it("sets ts to the LAST NON-OWNER message and firstTs to the first message", () => {
    const item = groupSlackMessages(thread, OPTS)[0]!;
    expect(item.ts).toBe(Math.round(parseFloat(secs(180)) * 1000));
    expect(item.firstTs).toBe(Math.round(parseFloat(secs(0)) * 1000));
  });

  it("sets from to the last non-owner sender with the slack id as externalId", () => {
    const item = groupSlackMessages(thread, OPTS)[0]!;
    expect(item.from).toEqual({ name: "Helen Lee", externalId: "U03HELEN" });
  });

  it("builds the snippet from the last <=4 non-owner messages as 'FirstName: text'", () => {
    const item = groupSlackMessages(thread, OPTS)[0]!;
    expect(item.body.snippet).toBe(
      ["Helen: first ask", "Dane: second point", "Helen: latest non-owner message"].join("\n"),
    );
  });

  it("truncates snippet lines to 160 chars and transcript texts to 500 chars", () => {
    const long = "x".repeat(700);
    const item = groupSlackMessages(
      [mk({ ts: secs(0), text: long })],
      OPTS,
    )[0]!;
    expect(item.body.transcript![0]!.text).toHaveLength(500);
    expect(item.body.snippet).toBe("Helen: " + "x".repeat(160));
  });

  it("keeps only the last 10 messages in the transcript with me flags", () => {
    const root2 = secs(1000);
    const msgs = Array.from({ length: 14 }, (_, i) =>
      mk({
        ts: secs(1000 + i * 60),
        threadTs: root2,
        userId: i % 2 === 0 ? "U03HELEN" : OWNER,
        userName: i % 2 === 0 ? "Helen Lee" : "Alex Montgomery",
        text: `m${i}`,
      }),
    );
    const item = groupSlackMessages(msgs, OPTS)[0]!;
    expect(item.body.transcript).toHaveLength(10);
    expect(item.body.transcript![0]!.text).toBe("m4");
    expect(item.body.transcript![9]!).toMatchObject({ text: "m13", me: true });
    expect(item.sourceMeta.count).toBe(14);
  });

  it("titles DMs as 'DM · <first names of up to 3 non-owner participants>'", () => {
    const msgs = [
      mk({ channelId: "G1", channelType: "mpim", channelName: "Group DM", ts: secs(0), userId: "U07DANA", userName: "Dana Meyer" }),
      mk({ channelId: "G1", channelType: "mpim", channelName: "Group DM", ts: secs(60), userId: "U08SIMON", userName: "Simon Reed" }),
      mk({ channelId: "G1", channelType: "mpim", channelName: "Group DM", ts: secs(120), userId: "U03HELEN", userName: "Helen Lee" }),
      mk({ channelId: "G1", channelType: "mpim", channelName: "Group DM", ts: secs(180), userId: "U04DANE", userName: "Dane Foley" }),
      mk({ channelId: "G1", channelType: "mpim", channelName: "Group DM", ts: secs(240), userId: OWNER, userName: "Alex Montgomery" }),
    ];
    const item = groupSlackMessages(msgs, OPTS)[0]!;
    expect(item.title).toBe("DM · Dana, Simon, Helen");
  });

  it("titles channel items with the channel name", () => {
    const item = groupSlackMessages([mk({ ts: secs(0) })], OPTS)[0]!;
    expect(item.title).toBe("growth");
  });

  it("cleans Slack markup via cleanSlack with the owner id", () => {
    const raw =
      "<@U02OWNER> can you check <https://x.com/a|this link> &amp; ping <@U099ABC>?";
    const item = groupSlackMessages(
      [mk({ ts: secs(0), text: raw, mentionsOwner: true })],
      OPTS,
    )[0]!;
    const expected = "@me can you check https://x.com/a & ping @user?";
    expect(item.body.transcript![0]!.text).toBe(expected);
    expect(item.body.snippet).toBe("Helen: " + expected);
  });

  it("falls back to https://app.slack.com when no permalink exists and records sourceMeta", () => {
    const item = groupSlackMessages(
      [mk({ ts: secs(0), participants: "Helen Lee, Alex Montgomery" })],
      OPTS,
    )[0]!;
    expect(item.urls.canonical).toBe("https://app.slack.com");
    expect(item.sourceMeta).toEqual({
      channel: "growth",
      participants: "Helen Lee, Alex Montgomery",
      count: 1,
    });
  });

  it("derives contentHash from title + snippet + ts", () => {
    const item = groupSlackMessages(thread, OPTS)[0]!;
    expect(item.contentHash).toBe(
      contentHash(item.title + item.body.snippet + String(item.ts)),
    );
  });
});

describe("groupSlackMessages — channel-mention context (groupRoot)", () => {
  it("groups context messages into the mention's item instead of their own", () => {
    const mentionTs = secs(300);
    const msgs = [
      // the mention found by search — a lone non-threaded channel message
      mk({ ts: mentionTs, mentionsOwner: true, userId: "U04DANE", userName: "Dane Foley", text: "<@U02OWNER> done" }),
      // the two messages before it, fetched as context
      mk({ ts: secs(100), groupRoot: mentionTs, userId: OWNER, userName: "Alex Montgomery", text: "can you give Max access to the wiki?" }),
      mk({ ts: secs(200), groupRoot: mentionTs, userId: "U08SIMON", userName: "Simon Reed", text: "sure, asking dane" }),
    ];
    const items = groupSlackMessages(msgs, OPTS);
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe("slack:C1|" + mentionTs);
    expect(items[0].body.transcript!.map((m) => m.text)).toEqual([
      "can you give Max access to the wiki?",
      "sure, asking dane",
      "@me done",
    ]);
    // the owner's own context message is IN the transcript (it is the context)
    expect(items[0].body.transcript![0].me).toBe(true);
    // ts still belongs to the mention, not the context
    expect(items[0].ts).toBe(Math.round(parseFloat(mentionTs) * 1000));
  });

  it("a context message that itself mentions the owner keeps its own card", () => {
    const mentionTs = secs(300);
    const earlierMentionTs = secs(150);
    const msgs = [
      mk({ ts: mentionTs, mentionsOwner: true, userId: "U04DANE", userName: "Dane Foley", text: "<@U02OWNER> and the second thing" }),
      // fetched as context for the newer mention, but it's a real mention itself
      mk({ ts: earlierMentionTs, groupRoot: mentionTs, mentionsOwner: true, userId: "U03HELEN", userName: "Helen Lee", text: "<@U02OWNER> first thing" }),
    ];
    const items = groupSlackMessages(msgs, OPTS);
    expect(items.map((i) => i.id).sort()).toEqual([
      "slack:C1|" + earlierMentionTs,
      "slack:C1|" + mentionTs,
    ]);
  });

  it("dedupes a message that arrived both from search and as context", () => {
    const mentionTs = secs(300);
    const msgs = [
      mk({ ts: mentionTs, mentionsOwner: true, userId: "U04DANE", userName: "Dane Foley", text: "<@U02OWNER> ping", permalink: "https://x/p1" }),
      // the same message came back in a context fetch for a later mention
      mk({ ts: mentionTs, groupRoot: secs(400), mentionsOwner: true, userId: "U04DANE", userName: "Dane Foley", text: "<@U02OWNER> ping" }),
    ];
    const items = groupSlackMessages(msgs, OPTS);
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe("slack:C1|" + mentionTs); // its own card, not swallowed
    expect(items[0].urls.canonical).toBe("https://x/p1"); // search permalink survives the merge
  });
});

describe("shared files: previews and the shape marker", () => {
  it("carries a file's preview through grouping and marks the row's shape", () => {
    const [item] = groupSlackMessages(
      [
        mk({
          ts: `${BASE}.000100`,
          text: "look at this",
          files: [
            {
              name: "Screenshot.heic",
              url: "https://slack.com/files/x",
              privateUrl: "https://files.slack.com/files-pri/T1-F1/screenshot.heic",
              thumbUrl: "https://files.slack.com/files-tmb/T1-F1-abc/screenshot_720.png",
              mimetype: "image/heic",
            },
          ],
        }),
      ],
      OPTS,
    );
    const file = (item!.body.transcript ?? []).flatMap((m) => m.files ?? [])[0]!;
    // the preview survives: a HEIC original renders nowhere, its PNG thumb does
    expect(file.thumbUrl).toBe(
      "https://files.slack.com/files-tmb/T1-F1-abc/screenshot_720.png",
    );
    // and the marker is what lets an ALREADY-STORED row pick the preview up:
    // the sweep rewrites a body only when contentHash or sourceMeta moved.
    // v3 = files carry a playable videoUrl.
    expect(item!.sourceMeta.filesV).toBe(3);
  });

  it("leaves the marker off a conversation with no files", () => {
    const [item] = groupSlackMessages([mk({ ts: `${BASE}.000200`, text: "no files here" })], OPTS);
    expect(item!.sourceMeta.filesV).toBeUndefined();
  });
});
