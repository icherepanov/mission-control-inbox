import { describe, expect, it } from "vitest";
import type { RuleSet } from "@mission-control/core";
import type { FeedItem } from "@mission-control/db";
import { buildCards } from "@/lib/cards";

/* Gmail links are rebuilt at the display boundary. A stored row may carry a
 * format that breaks (the /u/0/ account index, or the /u/<email>/ slot Gmail
 * answers with "Temporary Error"), and a thread already read in Gmail is never
 * swept again, so its link would stay dead. The card's id carries everything
 * the ?authuser= form needs, so the stored url does not matter. */

const rules: RuleSet = {
  version: 1,
  vips: [],
  team: [],
  bizdevKeywords: [],
  autoSenders: [],
  autoSubjects: [],
  securityKeywords: [],
  freshHours: 24,
  snoozeHour: 9,
  focusKeywords: [],
  focusChannels: [],
  deferKeywords: [],
  mutes: {},
  ladder: {},
};

function feedItem(id: string, source: string, canonical: string): FeedItem {
  return {
    item: {
      id,
      userId: "alex@acme.example",
      source,
      kind: "thread",
      title: "t",
      from: { name: "Somebody" },
      ts: Date.now(),
      body: { snippet: "s" },
      urls: { canonical, related: [] },
      sourceMeta: {},
      contentHash: "h",
    },
    digest: null,
    digestHash: null,
    state: "open",
    snoozedUntil: null,
    doneAt: null,
    wokeFromWaiting: false,
  } as unknown as FeedItem;
}

describe("buildCards — gmail url normalization", () => {
  it("rebuilds every stored format into the verified authuser form", () => {
    for (const stored of [
      "https://mail.google.com/mail/u/0/#all/00000000000000a1", // the account index form
      "https://mail.google.com/mail/u/alex%40acme.example/#all/00000000000000a1", // the Temporary Error form
      "https://mail.google.com/mail/?authuser=alex%40acme.example#all/00000000000000a1", // already correct
    ]) {
      const [card] = buildCards(
        [feedItem("gmail:00000000000000a1", "gmail", stored)],
        rules,
        "acme.example",
        "alex@acme.example",
      );
      expect(card!.url).toBe(
        "https://mail.google.com/mail/?authuser=alex%40acme.example#all/00000000000000a1",
      );
    }
  });

  it("addresses the link to the VIEWER, so a teammate opens their own mailbox", () => {
    const [card] = buildCards(
      [feedItem("gmail:abc", "gmail", "https://mail.google.com/mail/u/0/#all/abc")],
      rules,
      "acme.example",
      "dana@acme.example",
    );
    expect(card!.url).toContain("authuser=dana%40acme.example");
  });

  it("leaves non-gmail urls exactly as stored", () => {
    const slack = "https://acme.slack.com/archives/D1/p1700000000000100";
    const [card] = buildCards([feedItem("slack:D1|chan:1", "slack", slack)], rules, "acme.example", "alex@acme.example");
    expect(card!.url).toBe(slack);
  });

  it("falls back to the stored url when no viewer email is given", () => {
    const stored = "https://mail.google.com/mail/u/0/#all/abc";
    const [card] = buildCards([feedItem("gmail:abc", "gmail", stored)], rules, "acme.example");
    expect(card!.url).toBe(stored);
  });
});
