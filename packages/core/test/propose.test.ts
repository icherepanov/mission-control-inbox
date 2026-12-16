/* The proposals: what the assistant plans for each kind of card, and why. */
import { describe, expect, it } from "vitest";
import { agreement, isLiveRule, proposeFor, type ProposalInput } from "../src/policy/propose";

const triage = (m: Record<string, unknown>, full = ""): ProposalInput => ({
  source: "linear",
  kind: "issue_triage",
  title: "t",
  sourceMeta: { key: "GRO-1", priority: 2, ...m },
  full,
  routing: {
    labels: [
      { match: "^seo$", owner: "cory@acme.example", why: "SEO goes to Cory" },
      { match: "^analytics$", owner: "max@acme.example" },
    ],
    projects: [
      { match: "help center", owner: "dana" },
      { match: "product videos", owner: "Evangeline Strickland" },
    ],
  },
});

describe("proposeFor: Linear triage", () => {
  it("a subtask goes to Backlog, whatever else it has", () => {
    const p = proposeFor(triage({ key: "GRO-42", parent: "GRO-41", labels: ["Content"] }));
    expect(p).toMatchObject({ bucket: "approve", action: { kind: "backlog" }, rule: "triage-subtask" });
    expect(p.why).toContain("GRO-41");
  });
  it("no priority goes to Backlog", () => {
    expect(proposeFor(triage({ priority: 0 })).rule).toBe("triage-no-priority");
  });
  it("'Suggested owner' in the body wins over the owner map", () => {
    const p = proposeFor(triage({ labels: ["SEO"] }, "Scope...\nSuggested owner: Max\n"));
    expect(p).toMatchObject({ rule: "triage-suggested-owner", action: { kind: "route", assignee: "Max" } });
  });
  it("labels map work to its owner, then the project does", () => {
    expect(proposeFor(triage({ labels: ["Analytics"] })).action).toMatchObject({ kind: "route", assignee: "max@acme.example" });
    expect(proposeFor(triage({ project: "Q3: Help Center refresh" })).action).toMatchObject({ assignee: "dana" });
    expect(proposeFor(triage({ project: "Short product videos" })).action).toMatchObject({ assignee: "Evangeline Strickland" });
  });
  it("says why in the company's words, or fills them in", () => {
    expect(proposeFor(triage({ labels: ["SEO"] }))).toMatchObject({ title: "Route GRO-1 to Cory", why: 'Label "SEO": SEO goes to Cory.' });
    expect(proposeFor(triage({ labels: ["Analytics"] })).why).toBe('Label "Analytics": this goes to Max.');
  });
  it("a ticket no rule covers comes to the person, with or without a map", () => {
    const unknown = triage({ project: "Something new", labels: ["SEO-ish"] });
    expect(proposeFor(unknown)).toMatchObject({ bucket: "me", rule: "triage-needs-routing" });
    expect(proposeFor({ ...triage({ labels: ["SEO"] }), routing: undefined })).toMatchObject({ bucket: "me", rule: "triage-needs-routing" });
  });
});

describe("proposeFor: everything else", () => {
  it("an ask is the owner's: a reply for Slack and email, a decision when the brief says so", () => {
    expect(proposeFor({ source: "slack", kind: "mention", title: "x", digest: { ask: "Confirm the discount size", u: 2, type: "reply" } }))
      .toMatchObject({ bucket: "me", action: { kind: "reply" }, rule: "asked-reply", title: "Confirm the discount size" });
    expect(proposeFor({ source: "gmail", kind: "thread", title: "x", digest: { ask: "Decide on the support hire", u: 3, type: "decision" } }).action.kind).toBe("decide");
  });
  it("an invoice always waits for the owner", () => {
    expect(proposeFor({ source: "gmail", kind: "thread", title: "x", invoiceAsk: true, digest: { u: 0 } }).rule).toBe("invoice-approval");
  });
  it("a DM nobody has briefed yet is shown to the owner", () => {
    expect(proposeFor({ source: "slack", kind: "dm", title: "DM · Rory" }).rule).toBe("direct-unread");
  });
  it("nothing pending is a clear, counted per source", () => {
    const p = proposeFor({ source: "linear", kind: "issue_watch", title: "x", digest: { u: 0, ask: null } });
    expect(p).toMatchObject({ bucket: "approve", action: { kind: "clear" }, rule: "nothing-pending:linear" });
  });
});

describe("proposeFor: closed tickets", () => {
  it("a finished ticket of the owner's is a clear, not a decision", () => {
    const p = proposeFor({ source: "linear", kind: "issue_mine", title: "x", sourceMeta: { key: "GRO-57", statusType: "completed" }, digest: { u: 1 } });
    expect(p).toMatchObject({ bucket: "approve", action: { kind: "clear" }, rule: "linear-closed" });
  });
});

describe("agreement", () => {
  it("counts exact accepts over the newest window; an edit is not an accept", () => {
    const hundred = Array<"accept">(100).fill("accept");
    expect(agreement(hundred)).toEqual({ n: 100, accepted: 100, rate: 1 });
    expect(agreement([...hundred.slice(1), "edit"]).accepted).toBe(99);
    expect(agreement([]).rate).toBeNull();
    // the window slides: an old miss ages out
    expect(agreement(["reject", ...hundred]).accepted).toBe(100);
    const a = agreement([...Array<"accept">(20).fill("accept"), "reject", "edit", ...Array<"accept">(7).fill("accept")]);
    expect(a).toMatchObject({ n: 29, accepted: 27 });
  });
  it("knows which rules are still proposed", () => {
    expect(isLiveRule("nothing-pending:gmail")).toBe(true);
    expect(isLiveRule("linear-closed")).toBe(true);
    expect(isLiveRule("a-removed-rule")).toBe(false);
  });
});

import { ruleLabel } from "../src/policy/propose";

describe("rule names", () => {
  it("names every rule in plain words, per source where it applies", () => {
    expect(ruleLabel("triage-subtask")).toBe("Triage subtask → Backlog");
    expect(ruleLabel("nothing-pending:gmail")).toBe("Nothing pending → clear (email)");
    expect(ruleLabel("something-new")).toBe("something-new");
  });
});
