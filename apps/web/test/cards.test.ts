import { describe, expect, it } from "vitest";
import { seedRuleSet, getInstanceConfig } from "@mission-control/config";
import type { CanonicalItem } from "@mission-control/core";
import type { FeedItem } from "@mission-control/db";
import { buildCards } from "../lib/cards";

/* buildCards derives every field the stage renders: muteKey, invoiceAsk,
 * digestPending, the message tail. */

const rules = seedRuleSet(getInstanceConfig());

function item(over: Partial<CanonicalItem>): CanonicalItem {
  return {
    id: "gmail:1",
    userId: "u1",
    source: "gmail",
    kind: "thread",
    title: "Hello",
    from: { name: "Anna Kovacs", email: "anna@globex.example" },
    ts: Date.now(),
    body: { snippet: "hi" },
    urls: { canonical: "https://mail.google.com/x", related: [] },
    sourceMeta: {},
    contentHash: "h1",
    ...over,
  } as CanonicalItem;
}

function feedItem(over: Partial<CanonicalItem>, extra: Partial<FeedItem> = {}): FeedItem {
  return {
    item: item(over),
    digest: null,
    digestHash: null,
    state: "open",
    snoozedUntil: null,
    doneAt: null,
    wokeFromWaiting: false,
    ...extra,
  };
}

const linearMeta = { key: "GRO-1", statusType: "triage", status: "Triage" };

describe("buildCards — muteKey follows the core immunity rule", () => {
  it("triage and assigned Linear cards carry NO muteKey", () => {
    for (const kind of ["issue_triage", "issue_mine"]) {
      const [card] = buildCards(
        [feedItem({ id: "linear:1", source: "linear", kind, sourceMeta: linearMeta })],
        rules,
      );
      expect(card.muteKey, kind).toBeUndefined();
    }
  });

  it("a Linear @mention carries no muteKey either (Not relevant must not deepen the mute hiding mentions)", () => {
    const [card] = buildCards(
      [
        feedItem({
          id: "linear:2",
          source: "linear",
          kind: "issue_watch",
          sourceMeta: { ...linearMeta, statusType: "started", notifWeight: "mention" },
        }),
      ],
      rules,
    );
    expect(card.muteKey).toBeUndefined();
  });

  it("an ordinary watch card keeps the sender-mute learning", () => {
    const [card] = buildCards(
      [
        feedItem({
          id: "linear:3",
          source: "linear",
          kind: "issue_watch",
          from: { name: "Rory Lane", email: "rory@acme.example" },
          sourceMeta: { ...linearMeta, statusType: "started", notifWeight: "watch" },
        }),
      ],
      rules,
    );
    expect(card.muteKey).toBe("linear|rory@acme.example");
  });
});

describe("buildCards — derived flags", () => {
  it("marks an invoice decision with invoiceAsk (same predicate as the clear veto)", () => {
    const [card] = buildCards(
      [
        feedItem({
          title: "Invoice for April",
          body: { snippet: "Please approve the attached invoice for payment." },
        }),
      ],
      rules,
    );
    expect(card.invoiceAsk).toBe(true);
    const [plain] = buildCards([feedItem({ body: { snippet: "see you tomorrow" } })], rules);
    expect(plain.invoiceAsk).toBeUndefined();
  });

  it("digestPending only when open AND scored above AUTO AND the brief is stale", () => {
    const stale = feedItem({}, { digestHash: "old-hash" });
    const [pending] = buildCards([stale], rules);
    expect(pending.digestPending).toBe(true);

    const fresh = feedItem({}, { digestHash: "h1" });
    expect(buildCards([fresh], rules)[0].digestPending).toBe(false);

    const done = feedItem({}, { digestHash: "old-hash", state: "done" });
    expect(buildCards([done], rules)[0].digestPending).toBe(false);
  });

  it("ships only the newest 6 messages of a long thread", () => {
    const thread = Array.from({ length: 15 }, (_, i) => ({
      from: "Anna",
      ts: i,
      text: `msg ${i}`,
    }));
    const [card] = buildCards([feedItem({ body: { snippet: "s", thread } })], rules);
    expect(card.thread).toHaveLength(6);
    expect(card.thread?.[5]?.text).toBe("msg 14");
  });

  it("never ships the full body in the feed: the card loads it on demand", () => {
    const mail = feedItem({ body: { snippet: "s", full: "long body" } });
    expect(buildCards([mail], rules)[0].full).toBeUndefined();
  });

  it("addresses gmail links to the viewer's own mailbox", () => {
    const [card] = buildCards([feedItem({ id: "gmail:abc123" })], rules, undefined, "alex@acme.example");
    expect(card.url).toBe("https://mail.google.com/mail/?authuser=alex%40acme.example#all/abc123");
    // without a viewer the stored canonical stands
    const [stored] = buildCards([feedItem({ id: "gmail:abc123" })], rules);
    expect(stored.url).toBe("https://mail.google.com/x");
  });
});

describe("buildCards — the judge layer", () => {
  const signals = (over: Record<string, unknown> = {}) =>
    ({
      hash: "h1",
      ts: Date.now(),
      needsOwner: 0.9,
      nothingPending: 0.05,
      routine: 0.05,
      sensitive: 0.1,
      u: 3,
      uConf: 0.95,
      ...over,
    }) as never;

  const automated = () =>
    feedItem({
      id: "gmail:auto",
      from: { name: "Vercel", email: "no-reply@vercel.com" },
      title: "Production deployment failed",
    });

  it("lifts an automated card out of the AUTO net before any brief exists", () => {
    const [before] = buildCards([automated()], rules);
    expect(before.band).toBe("AUTO");
    const [after] = buildCards([automated()], rules, undefined, undefined, new Map([["gmail:auto", signals()]]));
    expect(after.band).toBe("P0");
  });

  it("ignores answers written for an older version of the card", () => {
    const [card] = buildCards(
      [automated()],
      rules,
      undefined,
      undefined,
      new Map([["gmail:auto", signals({ hash: "stale" })]]),
    );
    expect(card.band).toBe("AUTO");
  });

  it("changes nothing when no answers are passed at all", () => {
    const [with_, without] = [
      buildCards([automated()], rules, undefined, undefined, new Map())[0],
      buildCards([automated()], rules)[0],
    ];
    expect(with_.band).toBe(without.band);
  });
});

/* The feed is where a message gets cleaned for reading (readableText): lines
 * kept, code kept, Slack marks and emoji codes gone. */
describe("buildCards: message text a person reads", () => {
  it("keeps the shape of a message and drops its markup", () => {
    const rules = seedRuleSet(getInstanceConfig());
    const [card] = buildCards(
      [
        feedItem({
          source: "slack",
          body: {
            snippet: "*Setup guide* :one: bugs",
            transcript: [{ from: "Helen", ts: 1, text: "Odd message:\n```Page not found```\n:one: *bug* in `help_search`\n- a\n- b" }],
          },
        }),
      ],
      rules,
    );
    expect(card!.transcript![0]!.text).toBe("Odd message:\nPage not found\n1. bug in help_search\n• a\n• b");
    expect(card!.snippet).toBe("Setup guide 1. bugs");
  });
});
