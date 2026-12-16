import { describe, expect, it } from "vitest";
import type { CanonicalItem, RuleSet } from "../src/contracts";
import {
  UserPrefsPatchSchema,
  applyUserPrefs,
  isDeferrable,
  orgKeysIn,
} from "../src/policy/prefs";
import { scoreItem } from "../src/policy/score";

/* The PERSONAL layer: what one teammate says about their own feed — their
 * projects, their channels, what can wait — merged over the org ruleset by
 * applyUserPrefs and acted on by scoreItem.
 *
 * The invariant these tests exist to protect: a personal setting can raise what
 * someone sees, and lower the rest a little, but it can NEVER hide anything.
 * Nothing in this layer sets the AUTO band, which is what drives Gmail's silent
 * mark-as-read. */

const org: RuleSet = {
  version: 1,
  vips: ["dane@acme.example"],
  team: ["@acme.example"],
  bizdevKeywords: ["partnership"],
  autoSenders: ["no-reply"],
  autoSubjects: ["your receipt"],
  securityKeywords: ["verification code"],
  freshHours: 24,
  snoozeHour: 9,
  focusKeywords: [],
  focusChannels: [],
  deferKeywords: [],
  mutes: {},
  ladder: {},
};

function item(partial: Partial<CanonicalItem>): CanonicalItem {
  return {
    id: "gmail:1",
    userId: "u1",
    source: "gmail",
    kind: "thread",
    title: "subject",
    from: { name: "Somebody", email: "somebody@example.com" },
    ts: Date.now(),
    body: { snippet: "hello" },
    urls: { canonical: "https://example.com", related: [] },
    sourceMeta: {},
    contentHash: "h",
    ...partial,
  } as CanonicalItem;
}

describe("applyUserPrefs — the personal lists", () => {
  it("takes the projects, channels and parked topics this person named", () => {
    const out = applyUserPrefs(org, {
      focus: ["Project Northstar", "webinar"],
      channels: ["#war-room", "web-releases"],
      defer: ["recruiting"],
    });
    expect(out.focusKeywords).toEqual(["Project Northstar", "webinar"]);
    // a channel is stored bare in sourceMeta, so the "#" a person types is dropped
    expect(out.focusChannels).toEqual(["war-room", "web-releases"]);
    expect(out.deferKeywords).toEqual(["recruiting"]);
  });

  it("holds every personal list to the same length and dedupe rules as VIPs", () => {
    const out = applyUserPrefs(org, {
      focus: ["ab", "", "  ", "seo", "SEO", " seo "],
      channels: Array.from({ length: 40 }, (_, i) => `chan-${i}`),
    });
    // "ab" is two characters and anyIn is a substring test
    expect(out.focusKeywords).toEqual(["seo"]);
    expect(out.focusChannels.length).toBe(25);
  });

  it("ignores personal lists that are not lists of strings", () => {
    const out = applyUserPrefs(org, { focus: "seo", channels: 42, defer: null });
    expect(out.focusKeywords).toEqual([]);
    expect(out.focusChannels).toEqual([]);
    expect(out.deferKeywords).toEqual([]);
  });

  it("leaves one person's tuning out of everyone else's ruleset", () => {
    applyUserPrefs(org, { focus: ["seo"], channels: ["war-room"], defer: ["recruiting"] });
    expect(org.focusKeywords).toEqual([]);
    expect(org.focusChannels).toEqual([]);
    expect(org.deferKeywords).toEqual([]);
  });
});

describe("scoreItem — a project this person is driving", () => {
  const mine = applyUserPrefs(org, { focus: ["Project Northstar"], channels: ["war-room"] });

  it("lifts an email about it", () => {
    const plain = scoreItem(item({ title: "Notes from the vendor call" }), mine);
    const focused = scoreItem(item({ title: "Project Northstar vendor call" }), mine);
    expect(focused.score - plain.score).toBe(12);
    expect(focused.why).toContain("your focus");
  });

  it("lifts a message in a channel they named, and leaves other channels alone", () => {
    const here = scoreItem(
      item({ source: "slack", kind: "mention", sourceMeta: { channel: "war-room" } }),
      mine,
    );
    const elsewhere = scoreItem(
      item({ source: "slack", kind: "mention", sourceMeta: { channel: "random" } }),
      mine,
    );
    expect(here.score - elsewhere.score).toBe(12);
    expect(here.why).toContain("your channel");
    expect(elsewhere.why).not.toContain("your channel");
  });

  it("never boosts an automated email out of the AUTO pile", () => {
    const s = scoreItem(
      item({
        from: { name: "Billing", email: "no-reply@vendor.example" },
        title: "Project Northstar your receipt",
      }),
      mine,
    );
    expect(s.band).toBe("AUTO");
    expect(s.why).not.toContain("your focus");
  });
});

describe("scoreItem — a topic this person parked", () => {
  const mine = applyUserPrefs(org, { defer: ["recruiting"] });

  it("lowers it, and says so in plain words", () => {
    const plain = scoreItem(item({ title: "Interview notes" }), mine);
    const parked = scoreItem(item({ title: "recruiting interview notes" }), mine);
    expect(plain.score - parked.score).toBe(12);
    expect(parked.why).toContain("you said this can wait");
  });

  it("never files it away: the item stays in the queue", () => {
    const parked = scoreItem(item({ title: "recruiting update" }), mine);
    expect(parked.band).not.toBe("AUTO");
    expect(parked.score).toBeGreaterThan(0);
  });

  it("cannot touch a security email", () => {
    const s = scoreItem(
      item({ title: "recruiting portal verification code", body: { snippet: "code 123" } }),
      mine,
    );
    expect(s.why).toContain("security");
    expect(s.why).not.toContain("you said this can wait");
  });

  it("cannot touch work already assigned to this person", () => {
    const s = scoreItem(
      item({
        source: "linear",
        kind: "issue_mine",
        title: "recruiting page copy",
        sourceMeta: { key: "GRO-1", statusType: "started", priority: 2, dueDate: "2000-01-01" },
      }),
      mine,
    );
    expect(s.why).toContain("assigned to you");
    expect(s.why).not.toContain("you said this can wait");
    expect(s.band).toBe("P0");
  });

  it("cannot touch a Slack message that @mentions them", () => {
    const s = scoreItem(
      item({ source: "slack", kind: "mention", title: "recruiting sync" }),
      mine,
    );
    expect(s.why).toContain("@mentions you");
    expect(s.why).not.toContain("you said this can wait");
  });

  it("cannot demote an invoice waiting on their approval", () => {
    // a parked topic co-occurring with an invoice ask: "recruiting" is parked,
    // but the money decision is still this person's job — prefs.ts refuses to
    // let defer lists NAME money topics, and this closes the co-occurrence path
    const s = scoreItem(
      item({
        title: "Invoice for recruiting services, May",
        from: { name: "Hiring Agency", email: "billing@hiring.example" },
        body: { snippet: "Please approve the attached invoice for payment." },
      }),
      mine,
    );
    expect(s.why).toContain("invoice to approve");
    expect(s.why).not.toContain("you said this can wait");
    expect(s.band).toBe("P1");
  });

  it("still lets a parked topic lose to a project they are driving", () => {
    const both = applyUserPrefs(org, { focus: ["seo"], defer: ["recruiting"] });
    const s = scoreItem(item({ title: "seo work for the recruiting page" }), both);
    // +12 focus and −12 defer cancel out; the point is that neither one hides it
    expect(s.why).toContain("your focus");
    expect(s.why).toContain("you said this can wait");
    expect(s.band).not.toBe("AUTO");
  });
});

describe("the write boundary", () => {
  it("names the org keys a personal patch may not carry", () => {
    expect(orgKeysIn({ vips: ["dane"], team: ["outsider"], mutes: {} })).toEqual(["team", "mutes"]);
    expect(orgKeysIn({ vips: ["dane"], focus: ["seo"] })).toEqual([]);
    for (const junk of [null, undefined, "team", 42, []]) {
      expect(orgKeysIn(junk)).toEqual([]);
    }
  });

  it("accepts a real personal patch", () => {
    const ok = UserPrefsPatchSchema.safeParse({
      vips: ["dane@acme.example"],
      focus: ["Project Northstar"],
      channels: ["war-room"],
      defer: ["recruiting"],
      snoozeHour: 8,
      tunedAt: 1785500000000,
      tunedBy: "voice",
    });
    expect(ok.success).toBe(true);
  });

  it("refuses a malformed one instead of storing it", () => {
    for (const bad of [
      { vips: "dane" },
      { focus: [42] },
      { snoozeHour: 24 },
      { snoozeHour: 8.5 },
      { tunedBy: "telepathy" },
      { channels: Array.from({ length: 41 }, (_, i) => `c${i}`) },
    ]) {
      expect(UserPrefsPatchSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("drops keys nobody declared, so a typo cannot ride along", () => {
    const parsed = UserPrefsPatchSchema.parse({ focus: ["seo"], focuss: ["typo"] });
    expect(parsed).toEqual({ focus: ["seo"] });
  });
});

describe("a topic nobody may park", () => {
  it("refuses money, security, legal and outage words however they arrive", () => {
    // typed by hand, pasted, or written straight into prefs — one filter, in the
    // merge every path goes through
    const out = applyUserPrefs(org, {
      defer: ["recruiting", "refund reports", "invoice chasing", "the outage channel", "GDPR review"],
    });
    expect(out.deferKeywords).toEqual(["recruiting"]);
  });

  it("says so at the write boundary instead of dropping the entry silently", () => {
    expect(UserPrefsPatchSchema.safeParse({ defer: ["invoice"] }).success).toBe(false);
    expect(UserPrefsPatchSchema.safeParse({ defer: ["recruiting"] }).success).toBe(true);
    // a person may still WANT the word in a boost list; only parking is refused
    expect(UserPrefsPatchSchema.safeParse({ focus: ["invoice dashboard"] }).success).toBe(true);
  });

  it("keeps isDeferrable honest about substrings and case", () => {
    expect(isDeferrable("recruiting")).toBe(true);
    expect(isDeferrable("Refund")).toBe(false);
    expect(isDeferrable("vendor INVOICES")).toBe(false);
    expect(isDeferrable("security review")).toBe(false);
  });

  it("refuses an entry too short to match anything, rather than storing it inert", () => {
    expect(UserPrefsPatchSchema.safeParse({ focus: ["ai"] }).success).toBe(false);
    expect(UserPrefsPatchSchema.safeParse({ channels: ["#ai"] }).success).toBe(false);
    expect(UserPrefsPatchSchema.safeParse({ channels: ["#gro"] }).success).toBe(true);
  });

  it("lets an emptied day-start clear back to the workspace default", () => {
    expect(UserPrefsPatchSchema.safeParse({ snoozeHour: null }).success).toBe(true);
    expect(applyUserPrefs(org, { snoozeHour: null }).snoozeHour).toBe(org.snoozeHour);
  });
});
