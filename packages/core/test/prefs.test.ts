import { describe, expect, it } from "vitest";
import { applyUserPrefs } from "../src/policy/prefs";
import type { RuleSet } from "../src/contracts";

/* applyUserPrefs is the gate between "anything a person can PUT into their
 * profile" and "what actually scores their feed". PUT /api/profile takes any
 * jsonb, so everything that must not be settable has to die here. */

const rules: RuleSet = {
  version: 3,
  vips: ["dane@acme.example", "Theo Park"],
  team: ["@acme.example"],
  bizdevKeywords: ["partnership"],
  autoSenders: ["no-reply", "notification@slack"],
  autoSubjects: ["newsletter"],
  securityKeywords: ["verification code"],
  freshHours: 24,
  snoozeHour: 9,
  focusKeywords: [],
  focusChannels: [],
  deferKeywords: [],
  mutes: { "gmail|spam@x.com": 2 },
  ladder: {},
};

describe("applyUserPrefs", () => {
  it("leaves the ruleset alone when there are no prefs", () => {
    for (const empty of [undefined, null, {}, "nope", 42]) {
      expect(applyUserPrefs(rules, empty)).toEqual(rules);
    }
  });

  it("ADDS to the org VIP list instead of replacing it", () => {
    const out = applyUserPrefs(rules, { vips: ["dana@acme.example"] });
    expect(out.vips).toEqual(["dane@acme.example", "Theo Park", "dana@acme.example"]);
    // the org list is untouched for everyone else
    expect(rules.vips).toEqual(["dane@acme.example", "Theo Park"]);
  });

  it("does not duplicate an entry the org list already carries, whatever the case", () => {
    const out = applyUserPrefs(rules, { vips: ["DANE@acme.example", " theo park ", "dana@acme.example"] });
    expect(out.vips).toEqual(["dane@acme.example", "Theo Park", "dana@acme.example"]);
  });

  it("drops an entry too short to mean anything", () => {
    // list matching is a SUBSTRING test, so "ma" would boost marketing@,
    // max@ and half of gmail
    const out = applyUserPrefs(rules, { vips: ["ma", "x", "", "  ", "max@acme.example"] });
    expect(out.vips).toEqual(["dane@acme.example", "Theo Park", "max@acme.example"]);
  });

  it("caps the merged list, keeping the org entries", () => {
    const many = Array.from({ length: 60 }, (_, i) => `person${i}@acme.example`);
    const out = applyUserPrefs(rules, { vips: many });
    expect(out.vips.length).toBe(50);
    expect(out.vips.slice(0, 2)).toEqual(["dane@acme.example", "Theo Park"]);
  });

  it("takes snoozeHour only as a real hour of the day", () => {
    expect(applyUserPrefs(rules, { snoozeHour: 8 }).snoozeHour).toBe(8);
    expect(applyUserPrefs(rules, { snoozeHour: 0 }).snoozeHour).toBe(0);
    expect(applyUserPrefs(rules, { snoozeHour: 23 }).snoozeHour).toBe(23);
    for (const bad of [24, -1, 9.5, "9", null, true]) {
      expect(applyUserPrefs(rules, { snoozeHour: bad }).snoozeHour).toBe(9);
    }
  });

  it("IGNORES the lists that decide what gets hidden or boosted for a colleague", () => {
    const out = applyUserPrefs(rules, {
      autoSenders: ["dana@acme.example"],
      autoSubjects: ["contract"],
      team: ["outsider@example.com"],
      securityKeywords: [],
      bizdevKeywords: ["anything"],
      freshHours: 96,
      focusKeywords: [],
      focusChannels: [],
      deferKeywords: [],
      mutes: { "gmail|dane@acme.example": 5 },
      ladder: { "reply:ceo": 4 },
      version: 999,
    });
    expect(out.autoSenders).toEqual(rules.autoSenders);
    expect(out.autoSubjects).toEqual(rules.autoSubjects);
    expect(out.team).toEqual(rules.team);
    expect(out.securityKeywords).toEqual(rules.securityKeywords);
    expect(out.bizdevKeywords).toEqual(rules.bizdevKeywords);
    expect(out.freshHours).toBe(24);
    expect(out.mutes).toEqual(rules.mutes);
    expect(out.ladder).toEqual({});
    expect(out.version).toBe(3);
  });

  it("ignores a vips value that is not a list of strings", () => {
    expect(applyUserPrefs(rules, { vips: "dana@acme.example" }).vips).toEqual(rules.vips);
    expect(applyUserPrefs(rules, { vips: [1, {}, null] }).vips).toEqual(rules.vips);
  });
});

/* Auto-clear is OPT-IN per source: an inbox that marks itself read before its
 * owner asked for it is how @mentions get missed. */
import { autoClearEnabled, resolveAutoClear, triageGroomEnabled, UserPrefsPatchSchema } from "../src";

describe("autoClearEnabled — the per-source opt-in", () => {
  it("is OFF for everyone with nothing stored", () => {
    expect(autoClearEnabled("linear", {})).toBe(false);
    expect(autoClearEnabled("gmail", {})).toBe(false);
    expect(autoClearEnabled("linear", null)).toBe(false);
    expect(autoClearEnabled("linear", undefined)).toBe(false);
    expect(resolveAutoClear({ vips: ["a@b.co"] })).toEqual({ linear: false, gmail: false });
    expect(triageGroomEnabled({})).toBe(false);
  });

  it("is on only where the person said so", () => {
    expect(autoClearEnabled("linear", { autoClear: { linear: true } })).toBe(true);
    expect(autoClearEnabled("linear", { autoClear: { linear: false } })).toBe(false);
    // per source: turning Linear on says nothing about Gmail
    expect(resolveAutoClear({ autoClear: { linear: true } })).toEqual({ linear: true, gmail: false });
    expect(triageGroomEnabled({ triageGroom: true })).toBe(true);
  });

  it("ignores junk values instead of treating them as consent", () => {
    expect(autoClearEnabled("linear", { autoClear: { linear: "yes" } })).toBe(false);
    expect(autoClearEnabled("linear", { autoClear: "all" })).toBe(false);
    expect(autoClearEnabled("linear", { autoClear: { linear: 1 } })).toBe(false);
    expect(triageGroomEnabled({ triageGroom: "yes" })).toBe(false);
  });

  it("is accepted by the personal patch schema, strictly", () => {
    expect(UserPrefsPatchSchema.safeParse({ autoClear: { linear: true, gmail: false } }).success).toBe(true);
    expect(UserPrefsPatchSchema.safeParse({ autoClear: { slack: true } }).success).toBe(false);
    expect(UserPrefsPatchSchema.safeParse({ autoClear: { linear: "on" } }).success).toBe(false);
  });
});
