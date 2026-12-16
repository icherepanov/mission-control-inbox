import { describe, expect, it } from "vitest";
import type { CanonicalItem, TeamMember } from "@mission-control/core";
import type { InstanceConfig } from "@mission-control/config";
import type { LLMGateway } from "../src/gateway";
import { endOfWeek, suggestRouting, type RoutingWorkload } from "../src/routing";

/* A fixed MONDAY noon: deadline logic is day-of-week dependent, and tests
 * that use Date.now() would change meaning as the real week turns. */
const MONDAY = Date.parse("2026-08-03T12:00:00Z");
const FRIDAY_SAME_WEEK = "2026-08-07";

const cfg = {
  owner: { name: "Alex Montgomery", firstName: "Alex", role: "Head of Growth", company: "Acme" },
  teamNames: "Dane, Rory, Dana, Jordan",
} as unknown as InstanceConfig;

const directory: TeamMember[] = [
  { id: "u-r", name: "jordan@acme.example", displayName: "jordan", email: "jordan@acme.example", url: "https://linear.app/x/profiles/jordan" },
  { id: "u-e", name: "Dana Ortiz", displayName: "dana", email: "dana@acme.example", url: "https://linear.app/x/profiles/dana" },
];

const workload: RoutingWorkload[] = [
  { email: "jordan@acme.example", name: "Jordan", active: 4, recent: [{ title: "GRO-207 Customer event checklist", project: "Customer Events" }] },
];

const card = {
  id: "linear:t1",
  userId: "u",
  source: "linear",
  kind: "issue_triage",
  title: "GRO-253 · Create a demo account for the trade show",
  from: { name: "Rory Lane" },
  ts: Date.now(),
  body: { snippet: "Triage — needs a demo login" },
  urls: { canonical: "https://linear.app/x/issue/GRO-253", related: [] },
  sourceMeta: { key: "GRO-253", statusType: "triage" },
  contentHash: "h",
} as CanonicalItem;

const ctx = {
  projects: [{ name: "Trade Shows", description: "booths, demo accounts and follow-up emails" }],
  teams: ["Growth Team", "Product Team"],
  currentTeam: "Growth Team",
};

function gw(json: unknown): LLMGateway {
  return { complete: async () => JSON.stringify(json) };
}

describe("endOfWeek", () => {
  it("is Friday of the current week from a weekday", () => {
    expect(endOfWeek(MONDAY)).toBe(FRIDAY_SAME_WEEK);
    expect(endOfWeek(Date.parse("2026-08-06T09:00:00Z"))).toBe(FRIDAY_SAME_WEEK); // Thu
  });

  it("rolls to NEXT Friday from Friday and the weekend: a deadline of tonight is not actionable", () => {
    expect(endOfWeek(Date.parse("2026-08-07T15:00:00Z"))).toBe("2026-08-14"); // Fri
    expect(endOfWeek(Date.parse("2026-08-08T10:00:00Z"))).toBe("2026-08-14"); // Sat
    expect(endOfWeek(Date.parse("2026-08-09T10:00:00Z"))).toBe("2026-08-14"); // Sun
  });
});

describe("suggestRouting", () => {
  it("returns a validated proposal with project and no team change", async () => {
    const soon = "2026-08-05"; // Wednesday, inside the week
    const s = await suggestRouting(cfg, gw({
      assignee: "Jordan",
      status: "Todo",
      priority: "High",
      dueDate: soon,
      project: "trade shows",
      team: null,
      why: "owns the customer event tickets",
    }), card, directory, workload, ctx, MONDAY);
    expect(s).toMatchObject({
      assignee: "Jordan",
      assigneeEmail: "jordan@acme.example",
      status: "Todo",
      priority: "High",
      dueDate: soon,
      oversized: false,
      project: "Trade Shows",
      team: null,
    });
  });

  /* A routed task without a deadline drifts, so the week's end is the default. */
  it("defaults the deadline to the end of the current week when the model gives none", async () => {
    const s = await suggestRouting(cfg, gw({
      assignee: "Jordan", status: "Todo", priority: "Medium", dueDate: null,
    }), card, directory, workload, ctx, MONDAY);
    expect(s!.dueDate).toBe(FRIDAY_SAME_WEEK);
  });

  it("clamps a longer deadline back to the week when nothing justifies it", async () => {
    const s = await suggestRouting(cfg, gw({
      assignee: "Jordan", status: "Todo", priority: "High",
      dueDate: "2026-08-21", oversized: false,
    }), card, directory, workload, ctx, MONDAY);
    // an unjustified long deadline is how "this week" becomes "someday"
    expect(s!.dueDate).toBe(FRIDAY_SAME_WEEK);
  });

  it("keeps a longer deadline when the model justifies it as more than a week of work", async () => {
    const s = await suggestRouting(cfg, gw({
      assignee: "Jordan", status: "Todo", priority: "High",
      dueDate: "2026-08-21", oversized: true,
      why: "full help center rebuild, three weeks of work, should be split",
    }), card, directory, workload, ctx, MONDAY);
    expect(s!.dueDate).toBe("2026-08-21");
    expect(s!.oversized).toBe(true); // the card shows the worth-splitting hint
  });

  /* The scale: Urgent = the product is broken now · High = this week no
   * matter what · Medium = this week if free time · Low = fine if never done.
   * Status FOLLOWS the scale: only Low belongs in the backlog. */
  it("derives status from priority: the model cannot park High work in the backlog", async () => {
    const high = await suggestRouting(cfg, gw({
      assignee: "Jordan", status: "Backlog", priority: "High",
    }), card, directory, workload, ctx, MONDAY);
    expect(high!.status).toBe("Todo");

    const low = await suggestRouting(cfg, gw({
      assignee: "Jordan", status: "Todo", priority: "Low",
    }), card, directory, workload, ctx, MONDAY);
    expect(low!.status).toBe("Backlog");
  });

  it("has no None in the scale: a model that says None means Low", async () => {
    const s = await suggestRouting(cfg, gw({
      assignee: "Jordan", status: "Todo", priority: "None",
    }), card, directory, workload, ctx, MONDAY);
    expect(s!.priority).toBe("Low");
    expect(s!.status).toBe("Backlog");
  });

  it("degrades to null when the assignee isn't in the directory", async () => {
    const s = await suggestRouting(cfg, gw({ assignee: "Bob", status: "Todo", priority: "High" }), card, directory, workload, ctx);
    expect(s).toBeNull();
  });

  it("replaces a past due date with the week default, and drops an unknown project", async () => {
    const s = await suggestRouting(cfg, gw({
      assignee: "Dana Ortiz",
      status: "Backlog",
      priority: "silly",
      dueDate: "2020-01-01",
      project: "Nonexistent",
      team: "Made Up Team",
    }), card, directory, workload, ctx, MONDAY);
    expect(s).toMatchObject({
      assignee: "Dana Ortiz",
      status: "Todo", // unparseable priority -> Medium -> this week
      priority: "Medium",
      dueDate: FRIDAY_SAME_WEEK,
      project: null,
      team: null,
    });
  });

  it("prompts with the workload evidence and project briefs", async () => {
    let system = "";
    const gateway: LLMGateway = {
      complete: async (a) => {
        system = a.system;
        return JSON.stringify({ assignee: "Jordan", status: "Todo", priority: "Medium" });
      },
    };
    await suggestRouting(cfg, gateway, card, directory, workload, ctx, MONDAY);
    expect(system).toContain("GRO-207 Customer event checklist");
    expect(system).toContain("Trade Shows — booths, demo accounts and follow-up emails");
    expect(system).toContain('currently sits in "Growth');
    // the deadline rules reach the model with real dates resolved
    expect(system).toContain("end of the current week is " + FRIDAY_SAME_WEEK);
    expect(system).toContain("the product is broken RIGHT NOW");
  });

  it("returns null without a directory", async () => {
    expect(await suggestRouting(cfg, gw({}), card, [], workload, ctx)).toBeNull();
  });
});
