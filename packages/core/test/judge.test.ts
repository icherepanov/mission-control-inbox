/* The judge's rules: what a calibrated probability is allowed to change.
 *
 * The asymmetry is the point and is asserted here in both directions: a 0.6
 * may lift a card into view, and nothing short of the whole signal set at
 * 0.9+ may take an email out of the inbox — with the never-clear floor
 * outranking even that. */

import { describe, expect, it } from "vitest";
import type { CanonicalItem, Digest, RuleSet } from "../src/contracts";
import type { JudgeSignals } from "../src/policy/judge";
import {
  applyJudgeUrgency,
  compareJudge,
  judgeCurrent,
  judgePriority,
  judgeSaysNothingPending,
  judgeSaysPending,
  judgeSkipsDigest,
} from "../src/policy/judge";
import { gmailClearPath } from "../src/policy/score";

const rules: RuleSet = {
  version: 1,
  vips: ["dane@acme.example"],
  team: ["felix", "jordan", "rory"],
  bizdevKeywords: ["vela"],
  autoSenders: ["no-reply", "noreply", "notifications@"],
  autoSubjects: ["newsletter"],
  securityKeywords: ["vulnerability", "breach"],
  freshHours: 24,
  snoozeHour: 9,
  focusKeywords: [],
  focusChannels: [],
  deferKeywords: [],
  mutes: {},
  ladder: {},
};

const NOW = Date.parse("2026-09-18T12:00:00Z");
const DAY = 86_400_000;

function signals(partial: Partial<JudgeSignals> = {}): JudgeSignals {
  return {
    hash: "h",
    ts: NOW,
    needsOwner: 0.02,
    nothingPending: 0.97,
    routine: 0.96,
    sensitive: 0.01,
    u: 0,
    uConf: 0.96,
    ...partial,
  };
}

function mail(partial: Partial<CanonicalItem> = {}): CanonicalItem {
  return {
    id: "gmail:x",
    userId: "u1",
    source: "gmail",
    kind: "thread",
    title: "Your weekly usage summary",
    from: { name: "Vercel", email: "no-reply@vercel.com" },
    ts: NOW - 2 * DAY,
    body: { snippet: "Here is what happened on your projects this week." },
    urls: { canonical: "https://example.com", related: [] },
    sourceMeta: {},
    contentHash: "h",
    ...partial,
  } as CanonicalItem;
}

describe("answers only count for the content they were given", () => {
  it("ignores a signal set written for an older version of the item", () => {
    expect(judgeCurrent(signals({ hash: "old" }), "h")).toBe(false);
    expect(judgeCurrent(signals(), "h")).toBe(true);
    expect(judgeCurrent(null, "h")).toBe(false);
  });
});

describe("clearing mail needs the whole signal set to agree", () => {
  it("clears on a confident routine verdict", () => {
    expect(judgeSaysNothingPending(signals())).toBe(true);
  });

  it("refuses when any one signal hesitates", () => {
    expect(judgeSaysNothingPending(signals({ nothingPending: 0.88 }))).toBe(false);
    expect(judgeSaysNothingPending(signals({ needsOwner: 0.2 }))).toBe(false);
    expect(judgeSaysNothingPending(signals({ sensitive: 0.4 }))).toBe(false);
    expect(judgeSaysNothingPending(signals({ u: 1 }))).toBe(false);
    expect(judgeSaysNothingPending(null)).toBe(false);
  });

  it("treats a coin flip as no answer at all", () => {
    expect(judgeSaysNothingPending(signals({ nothingPending: 0.5, needsOwner: 0.5 }))).toBe(false);
    expect(applyJudgeUrgency("AUTO", signals({ u: 2, uConf: 0.3 }), ["automated"])).toBe("AUTO");
  });
});

describe("lifting a card is allowed on a weaker signal", () => {
  it("lifts automated mail out of the AUTO net by level", () => {
    const why = ["automated"];
    expect(applyJudgeUrgency("AUTO", signals({ u: 3, uConf: 0.8 }), why)).toBe("P0");
    expect(applyJudgeUrgency("AUTO", signals({ u: 2, uConf: 0.8 }), why)).toBe("P1");
    expect(applyJudgeUrgency("AUTO", signals({ u: 1, uConf: 0.8 }), why)).toBe("P2");
    expect(applyJudgeUrgency("AUTO", signals({ u: 0, needsOwner: 0.7, uConf: 0.6 }), why)).toBe("P2");
  });

  it("leaves a card the owner muted alone", () => {
    expect(
      applyJudgeUrgency("AUTO", signals({ u: 3, uConf: 0.99 }), ["muted by you (2)"]),
    ).toBe("AUTO");
  });

  it("raises an existing band but never lowers one", () => {
    expect(applyJudgeUrgency("P2", signals({ u: 3, uConf: 0.9 }), [])).toBe("P0");
    expect(applyJudgeUrgency("P2", signals({ u: 2, uConf: 0.9 }), [])).toBe("P1");
    expect(applyJudgeUrgency("P0", signals({ u: 0, uConf: 0.99 }), [])).toBe("P0");
    expect(applyJudgeUrgency("P1", signals({ u: 0, uConf: 0.99 }), [])).toBe("P1");
  });
});

describe("skipping a brief", () => {
  it("skips only a routine notice that asks nothing", () => {
    expect(judgeSkipsDigest(signals())).toBe(true);
    expect(judgeSkipsDigest(signals({ routine: 0.6 }))).toBe(false);
    expect(judgeSkipsDigest(signals({ needsOwner: 0.5 }))).toBe(false);
    expect(judgeSkipsDigest(signals({ u: 1 }))).toBe(false);
    expect(judgeSkipsDigest(null)).toBe(false);
    // the bar matches clearing exactly: an unbriefed card that is never
    // cleared would be invisible unread mail
    expect(judgeSkipsDigest(signals({ sensitive: 0.6 }))).toBe(false);
  });

  it("orders enrichment by what the judge thinks is urgent, and never starves an unjudged item", () => {
    expect(judgePriority(signals({ u: 3, needsOwner: 0.9 }))).toBeGreaterThan(
      judgePriority(signals({ u: 1, needsOwner: 0.5 })),
    );
    // an item with no answers sorts as if it were mildly urgent
    expect(judgePriority(null)).toBe(1);
    expect(judgePriority(null)).toBeGreaterThan(judgePriority(signals()));
  });
});

describe("the judge inside the Gmail clear decision", () => {
  const base = { digestCurrent: false, digest: null, now: NOW };

  it("clears automated mail on its own verdict, with its own path name", () => {
    expect(gmailClearPath(mail({ title: "Your usage report" }), rules, { ...base, judge: signals() })).toBe(
      "judge-auto",
    );
  });

  it("does nothing without a verdict", () => {
    expect(gmailClearPath(mail({ title: "Your usage report" }), rules, base)).toBeNull();
  });

  it("never clears past the veto floor, however certain it is", () => {
    const certain = signals({ nothingPending: 1, needsOwner: 0, sensitive: 0, uConf: 1 });
    // a login code
    expect(
      gmailClearPath(
        mail({ title: "Your verification code is 123456" }),
        rules,
        { ...base, judge: certain },
      ),
    ).toBeNull();
    // an invoice
    expect(
      gmailClearPath(
        mail({ title: "Invoice INV-4021 is due", body: { snippet: "Please pay the attached invoice." } }),
        rules,
        { ...base, judge: certain },
      ),
    ).toBeNull();
    // a VIP
    expect(
      gmailClearPath(
        mail({ from: { name: "Dane Foley", email: "dane@acme.example" }, title: "quick thing" }),
        rules,
        { ...base, judge: certain },
      ),
    ).toBeNull();
  });

  it("lets a fresh brief keep the last word over the judge", () => {
    const pending: Digest = { gist: "g", ask: "answer this", context: "", action: "reply", u: 2 };
    expect(
      gmailClearPath(mail({ title: "Your usage report" }), rules, {
        digestCurrent: true,
        digest: pending,
        judge: signals(),
        now: NOW,
      }),
    ).toBeNull();
  });

  it("holds back named noise when the judge is certain something is waiting", () => {
    const newsletter = mail({ title: "Monthly newsletter", from: { name: "Globex", email: "noreply@globex.example" } });
    expect(gmailClearPath(newsletter, rules, base)).toBe("named-noise");
    expect(
      gmailClearPath(newsletter, rules, { ...base, judge: signals({ needsOwner: 0.95 }) }),
    ).toBeNull();
    // ... but a hesitant judge does not block the allowlist
    expect(
      gmailClearPath(newsletter, rules, { ...base, judge: signals({ needsOwner: 0.6 }) }),
    ).toBe("named-noise");
  });

  it("knows when something IS pending", () => {
    expect(judgeSaysPending(signals({ needsOwner: 0.93 }))).toBe(true);
    expect(judgeSaysPending(signals({ u: 2, uConf: 0.95 }))).toBe(true);
    expect(judgeSaysPending(signals({ u: 2, uConf: 0.4 }))).toBe(false);
    expect(judgeSaysPending(signals())).toBe(false);
  });
});

describe("shadow comparison", () => {
  const digest = (u: 0 | 1 | 2 | 3, ask: string | null): Digest => ({
    gist: "g",
    ask,
    context: "",
    action: "read",
    u,
  });

  it("reports agreement and each direction of disagreement", () => {
    expect(compareJudge(signals({ u: 0 }), digest(0, null))).toBe("match");
    expect(compareJudge(signals({ u: 3, needsOwner: 0.9 }), digest(0, null))).toBe("judge_higher");
    expect(compareJudge(signals({ u: 0 }), digest(3, "decide"))).toBe("judge_lower");
    expect(compareJudge(signals(), null)).toBe("no_digest");
    expect(compareJudge(null, digest(1, null))).toBe("no_digest");
  });
});
