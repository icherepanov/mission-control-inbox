/* Triage grooming, pinned on a noisy Triage: unprioritised tickets, subtasks
 * under a parent, and the ones that genuinely need routing. */

import { describe, expect, it } from "vitest";
import { groomTriage, groomVerdict, pickBacklogState, type GroomIssue } from "../src/triage-groom";

const NOW = Date.parse("2026-09-25T21:00:00.000Z");
const issue = (over: Partial<GroomIssue>): GroomIssue => ({
  id: "u1",
  identifier: "GRO-1",
  title: "t",
  url: "https://linear.app/x",
  priority: 2,
  createdAt: "2026-09-24T15:01:00.000Z",
  dueDate: null,
  parentIdentifier: null,
  ...over,
});

describe("groomVerdict", () => {
  it("a subtask goes to Backlog: the parent is what gets routed", () => {
    expect(groomVerdict(issue({ parentIdentifier: "GRO-309" }), NOW)).toEqual({
      move: true,
      reason: "subtask of GRO-309",
    });
  });

  it("no priority means not shaped yet", () => {
    expect(groomVerdict(issue({ priority: 0 }), NOW)).toEqual({ move: true, reason: "no priority set yet" });
    expect(groomVerdict(issue({ priority: null }), NOW).move).toBe(true);
  });

  it("never moves a ticket twice: back in Triage, a person put it there", () => {
    expect(groomVerdict(issue({ priority: 0 }), NOW, { movedBefore: true })).toEqual({ move: false, why: "moved once already; a person put it back" });
  });

  it("a prioritised top-level ticket stays: it needs a routing decision", () => {
    expect(groomVerdict(issue({}), NOW)).toEqual({ move: false, why: "ready to route" });
  });

  it("leaves a just-filed ticket alone: its author may still be filling it in", () => {
    expect(groomVerdict(issue({ priority: 0, createdAt: "2026-09-25T20:55:00.000Z" }), NOW).move).toBe(false);
  });

  it("a due date within a week keeps it in Triage whatever it lacks", () => {
    expect(groomVerdict(issue({ priority: 0, dueDate: "2026-09-28" }), NOW)).toEqual({
      move: false,
      why: "due within a week",
    });
    expect(groomVerdict(issue({ priority: 0, dueDate: "2026-10-20" }), NOW).move).toBe(true);
  });

  // an automation that files with no priority on purpose, for a person to route
  it("a ticket with a keep label waits in Triage, priority or not", () => {
    const keepLabels = ["From Meeting"];
    expect(groomVerdict(issue({ priority: 0, labels: ["From Meeting"] }), NOW, { keepLabels })).toEqual({
      move: false,
      why: "labelled From Meeting: waits for a person",
    });
    expect(groomVerdict(issue({ priority: 0, labels: ["Docs", " from meeting "] }), NOW, { keepLabels }).move).toBe(false);
    expect(groomVerdict(issue({ parentIdentifier: "GRO-309", labels: ["From Meeting"] }), NOW, { keepLabels }).move).toBe(false);
    expect(groomVerdict(issue({ priority: 0, labels: ["Docs"] }), NOW, { keepLabels }).move).toBe(true);
    expect(groomVerdict(issue({ priority: 0, labels: ["From Meeting"] }), NOW).move).toBe(true);
  });
});

describe("pickBacklogState", () => {
  it("prefers the state named Backlog over another backlog-type one (Icebox)", () => {
    expect(
      pickBacklogState([
        { id: "ice", name: "Icebox", type: "backlog" },
        { id: "tri", name: "Triage", type: "triage" },
        { id: "bl", name: "Backlog", type: "backlog" },
      ]),
    ).toEqual({ id: "bl", name: "Backlog", type: "backlog" });
    expect(pickBacklogState([{ id: "tri", name: "Triage", type: "triage" }])).toBeNull();
  });
});

const STATES = {
  nodes: [
    { id: "tri", name: "Triage", type: "triage" },
    { id: "ice", name: "Icebox", type: "backlog" },
    { id: "bl", name: "Backlog", type: "backlog" },
  ],
};
const team = { id: "T_GRO", states: STATES };

function fakeLinear(recheck: Record<string, { team: string; state: string }>) {
  const moves: { id: string; stateId: string }[] = [];
  const request = async (query: string, vars?: Record<string, unknown>) => {
    if (query.includes("GroomTriage")) {
      return {
        data: {
          issues: {
            nodes: [
              { id: "a", identifier: "GRO-306", title: "Community forum rules", url: "u", priority: 0, createdAt: "2026-09-24T15:01:33Z", team },
              { id: "b", identifier: "GRO-310", title: "Record the setup videos", url: "u", priority: 2, createdAt: "2026-09-25T12:11:56Z", parent: { identifier: "GRO-309" }, team },
              { id: "c", identifier: "GRO-309", title: "Video guides for new customers", url: "u", priority: 2, createdAt: "2026-09-25T12:11:00Z", team },
              // moved to another team between the listing and the move
              { id: "d", identifier: "GRO-302", title: "Support handover checklist", url: "u", priority: 0, createdAt: "2026-09-02T20:29:59Z", team },
            ],
          },
        },
      };
    }
    if (query.includes("GroomRecheck")) {
      const r = recheck[String(vars?.id)];
      return { data: { issue: { id: vars?.id, team: { id: r.team }, state: { name: r.state, type: "triage" } } } };
    }
    if (query.includes("GroomMove")) {
      moves.push({ id: String(vars?.id), stateId: String(vars?.stateId) });
      return { data: { issueUpdate: { success: true } } };
    }
    throw new Error("unexpected query");
  };
  return { request, moves };
}

describe("groomTriage", () => {
  it("moves what is not ready to the team's Backlog, re-checking each ticket first", async () => {
    const { request, moves } = fakeLinear({
      a: { team: "T_GRO", state: "Triage" },
      b: { team: "T_GRO", state: "Triage" },
      d: { team: "T_PRODUCT", state: "Triage" }, // now that team's call
    });
    const calls: [string, Record<string, unknown> | undefined][] = [];
    const recorded = (q: string, v?: Record<string, unknown>) => (calls.push([q, v]), request(q, v));
    const res = await groomTriage(recorded, { team: "GRO", triageStatus: "Triage", now: NOW });
    // the team by its key: a lookup by name breaks when the team is renamed
    expect(calls[0]![1]).toMatchObject({ team: { key: { eq: "GRO" } }, triage: "Triage" });
    expect(calls[0]![0]).toContain("$team: TeamFilter!");
    expect(res.moved.map((m) => `${m.identifier}: ${m.reason}`)).toEqual([
      "GRO-306: no priority set yet",
      "GRO-310: subtask of GRO-309",
    ]);
    expect(moves).toEqual([
      { id: "a", stateId: "bl" },
      { id: "b", stateId: "bl" },
    ]);
    expect(res.kept).toEqual([{ identifier: "GRO-309", why: "ready to route" }]);
    expect(res.skipped).toEqual([{ identifier: "GRO-302", why: "left Triage meanwhile" }]);
    expect(res.backlogState).toBe("Backlog");
  });

  it("skips tickets it moved before, and still moves the rest", async () => {
    const { request, moves } = fakeLinear({
      a: { team: "T_GRO", state: "Triage" },
      b: { team: "T_GRO", state: "Triage" },
      d: { team: "T_PRODUCT", state: "Triage" },
    });
    const res = await groomTriage(request, { team: "GRO", triageStatus: "Triage", now: NOW, movedBefore: new Set(["a"]) });
    expect(moves).toEqual([{ id: "b", stateId: "bl" }]);
    expect(res.kept).toContainEqual({ identifier: "GRO-306", why: "moved once already; a person put it back" });
  });

  it("reads labels from Linear and leaves a From Meeting ticket in Triage", async () => {
    const moves: { id: string; stateId: string }[] = [];
    const request = async (query: string, vars?: Record<string, unknown>) => {
      if (query.includes("GroomTriage")) {
        expect(query).toContain("labels");
        return {
          data: {
            issues: {
              nodes: [
                { id: "m", identifier: "GRO-328", title: "Cookie text on /pricing", url: "u", priority: 0, createdAt: "2026-09-24T15:01:00Z", labels: { nodes: [{ name: "From Meeting" }] }, team },
                { id: "n", identifier: "GRO-306", title: "Community forum rules", url: "u", priority: 0, createdAt: "2026-09-24T15:01:33Z", labels: { nodes: [] }, team },
              ],
            },
          },
        };
      }
      if (query.includes("GroomRecheck")) {
        return { data: { issue: { id: vars?.id, team: { id: "T_GRO" }, state: { name: "Triage", type: "triage" } } } };
      }
      if (query.includes("GroomMove")) {
        moves.push({ id: String(vars?.id), stateId: String(vars?.stateId) });
        return { data: { issueUpdate: { success: true } } };
      }
      throw new Error("unexpected query");
    };
    const res = await groomTriage(request, { team: "GRO", triageStatus: "Triage", now: NOW, keepLabels: ["From Meeting"] });
    expect(moves).toEqual([{ id: "n", stateId: "bl" }]);
    expect(res.kept).toEqual([{ identifier: "GRO-328", why: "labelled From Meeting: waits for a person" }]);
  });

  it("a dry run writes nothing", async () => {
    const { request, moves } = fakeLinear({});
    const res = await groomTriage(request, { team: "GRO", triageStatus: "Triage", now: NOW, dryRun: true });
    expect(res.moved.map((m) => m.identifier)).toEqual(["GRO-306", "GRO-310", "GRO-302"]);
    expect(moves).toEqual([]);
  });
});
