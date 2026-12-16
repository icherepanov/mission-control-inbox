import { describe, expect, it, vi } from "vitest";
import type { AdapterContext } from "@mission-control/core";
import { addIssueComment, cancelIssue, createLinearIssue, fetchTriageOptions, isTriageTeam, matchWorkflowState, triageTeamFilter, updateIssueFields } from "../src/index";
import { classifyNotification, namesHandle } from "../src/source";
import type { LinearClientLike } from "../src/types";

describe("classifyNotification", () => {
  const base = { actorName: "Dane", isBot: false, issueClosed: false, ownerInvolved: false };
  it("surfaces mentions and assignments as high signal", () => {
    expect(classifyNotification({ ...base, type: "issueMention" })).toMatchObject({ surface: true, weight: "mention" });
    expect(classifyNotification({ ...base, type: "issueAssignedToYou" })).toMatchObject({ surface: true, weight: "assign" });
  });
  it("auto-reads bot notifications and reactions (noise)", () => {
    expect(classifyNotification({ ...base, type: "issueNewComment", isBot: true })).toMatchObject({ surface: false, autoRead: true });
    expect(classifyNotification({ ...base, type: "issueEmojiReaction" })).toMatchObject({ surface: false, autoRead: true });
  });
  it("auto-reads a status change on a closed issue you're not part of, but surfaces it if you're involved", () => {
    expect(classifyNotification({ ...base, type: "issueStatusChanged", issueClosed: true, ownerInvolved: false })).toMatchObject({ surface: false, autoRead: true });
    expect(classifyNotification({ ...base, type: "issueStatusChanged", ownerInvolved: true })).toMatchObject({ surface: true, weight: "comment" });
  });
  /* A comment posted through the API carries "@alex" as plain text, and Linear
   * files it as an ordinary comment, which a muted sender would hide. */
  it("a plain comment that names the owner by handle is a mention", () => {
    expect(classifyNotification({ ...base, type: "issueNewComment", namesOwner: true })).toMatchObject({ surface: true, autoRead: false, weight: "mention", reason: "@mention by Dane" });
    expect(classifyNotification({ ...base, type: "issueNewComment" })).toMatchObject({ weight: "comment" });
    // a bot naming the owner stays noise; a status change is not a comment
    expect(classifyNotification({ ...base, type: "issueNewComment", isBot: true, namesOwner: true })).toMatchObject({ surface: false });
    expect(classifyNotification({ ...base, type: "issueStatusChanged", namesOwner: true }).weight).not.toBe("mention");
  });
  it("namesHandle reads the handle as a word", () => {
    expect(namesHandle("## Summary (Mar 8, assistant for Dane) @alex\n\nOne question for you", "alex")).toBe(true);
    expect(namesHandle("The release waits for @alex's OK.", "alex")).toBe(true);
    expect(namesHandle("@Alex, can you take a look?", "alex")).toBe(true);
    expect(namesHandle("cc @alexa and @rory", "alex")).toBe(false);
    expect(namesHandle("mail x@alex.com", "alex")).toBe(false);
    expect(namesHandle("@max7 please check", "max")).toBe(false);
    expect(namesHandle(null, "alex")).toBe(false);
  });
  it("never auto-reads an unknown type (don't lose signal)", () => {
    expect(classifyNotification({ ...base, type: "somethingNew" })).toMatchObject({ surface: true, autoRead: false });
  });

  /* A closure is a finished decision. When the owner only filed the issue and
   * someone else was assigned, there is nothing left to do, so the notice is
   * cleaned instead of becoming a card. */
  it("cleans a closure on an issue you only filed, surfaces one on work assigned to you", () => {
    expect(
      classifyNotification({
        ...base,
        type: "issueStatusChanged",
        issueClosed: true,
        ownerInvolved: true, // creator
        ownerIsAssignee: false,
      }),
    ).toMatchObject({ surface: false, autoRead: true });
    expect(
      classifyNotification({
        ...base,
        type: "issueStatusChanged",
        issueClosed: true,
        ownerInvolved: true,
        ownerIsAssignee: true, // someone closed YOUR ticket
      }),
    ).toMatchObject({ surface: true, autoRead: false, weight: "comment" });
  });

  it("auto-reads named no-action types (product news, resolved threads, view adds)", () => {
    for (const type of [
      "productAnnouncement",
      "welcomeMessage",
      "issueThreadResolved",
      "issueAddedToView",
      "issueCommentReaction",
    ]) {
      expect(classifyNotification({ ...base, type }), type).toMatchObject({
        surface: false,
        autoRead: true,
      });
    }
  });

  /* Linear stamps isLinearActor=true on anything its integrations deliver,
   * including a review request arriving through the GitHub integration with
   * actor=null and botActor=Linear. Keying auto-read off that flag would
   * silently clean real review requests. */
  it("surfaces an integration-delivered review request (isLinearActor is not a noise signal)", () => {
    expect(
      classifyNotification({
        ...base,
        type: "pullRequestReviewRequested",
        actorName: "",
        hasIssue: false,
      }),
    ).toMatchObject({ surface: true, autoRead: false, weight: "comment" });
  });

  /* A review requested from the "Reviewers" GROUP is fanned out to every member's
   * inbox, even when the owner is not tagged, assigned, subscribed or
   * commenting. The subtitle carries the addressing, so a group-addressed
   * review request is named noise; a personal one ("… from you") or any
   * unknown phrasing still surfaces. */
  it("cleans a review requested from a GROUP the owner isn't involved with", () => {
    expect(
      classifyNotification({
        ...base,
        type: "pullRequestReviewRequested",
        actorName: "Felix Rossi",
        hasIssue: false,
        subtitle: "Felix Rossi requested a review from Reviewers",
      }),
    ).toMatchObject({ surface: false, autoRead: true });
  });

  it("surfaces a group review request when the owner IS involved with the issue", () => {
    expect(
      classifyNotification({
        ...base,
        type: "pullRequestReviewRequested",
        actorName: "Felix Rossi",
        ownerInvolved: true,
        hasIssue: false,
        subtitle: "Felix Rossi requested a review from Reviewers",
      }),
    ).toMatchObject({ surface: true, autoRead: false });
  });

  it("surfaces a review requested from the owner personally", () => {
    expect(
      classifyNotification({
        ...base,
        type: "pullRequestReviewRequested",
        actorName: "Felix Rossi",
        hasIssue: false,
        subtitle: "Felix Rossi requested a review from you",
      }),
    ).toMatchObject({ surface: true, autoRead: false, weight: "comment" });
  });

  it("surfaces issue-less notifications instead of dropping them", () => {
    expect(
      classifyNotification({ ...base, type: "pullRequestReviewRequested", hasIssue: false }),
    ).toMatchObject({ surface: true, autoRead: false, weight: "comment" });
    expect(
      classifyNotification({ ...base, type: "projectUpdateCreated", hasIssue: false }),
    ).toMatchObject({ surface: true, autoRead: false, weight: "watch" });
    expect(
      classifyNotification({ ...base, type: "documentMention", hasIssue: false }),
    ).toMatchObject({ surface: true, autoRead: false, weight: "mention" });
  });

  /* THE invariant: surface OR autoRead, never neither. "Neither" leaves the
   * notification unread in Linear and invisible in the app. Covers every concrete Linear notification type across the
   * closed/involved/assignee/hasIssue matrix. */
  it("every notification lands in exactly one of surface | autoRead", () => {
    const types = [
      "issueMention", "issueCommentMention", "issueAssignedToYou", "issueUnassignedFromYou",
      "issueNewComment", "issueStatusChanged", "issueDue", "issueBlocking", "issueUnblocked",
      "issueEmojiReaction", "issueCommentReaction", "issueThreadResolved", "issueAddedToView",
      "issueSubscribed", "triageResponsibilityIssueAddedToTriage", "pullRequestReviewRequested",
      "projectUpdateCreated", "projectUpdateMentionedYou", "documentMention", "postMention",
      "customerNeedCreated", "customerRequestCreated", "oauthClientApproval",
      "welcomeMessage", "usageAlert", "productAnnouncement", "workflowDefinition",
      "somethingLinearShipsNextYear",
    ];
    for (const type of types) {
      for (const issueClosed of [false, true]) {
        for (const ownerInvolved of [false, true]) {
          for (const ownerIsAssignee of [false, true]) {
            for (const hasIssue of [false, true]) {
              for (const isBot of [false, true]) {
                const cls = classifyNotification({
                  type,
                  actorName: "Dane",
                  isBot,
                  issueClosed,
                  ownerInvolved,
                  ownerIsAssignee,
                  hasIssue,
                });
                expect(
                  cls.surface || cls.autoRead,
                  `${type} closed=${issueClosed} involved=${ownerInvolved} assignee=${ownerIsAssignee} hasIssue=${hasIssue} bot=${isBot} was stranded`,
                ).toBe(true);
              }
            }
          }
        }
      }
    }
  });
});

const ctx: AdapterContext = {
  userId: "alex@acme.example",
  config: {
    owner: { email: "alex@acme.example", name: "Alex", firstName: "Alex" },
    linear: { triageTeam: "Growth Team", triageStatus: "Triage", lookbackDays: 7 },
    slack: { lookbackDays: 3 },
    freshHours: 24,
  },
  credentials: { apiKey: "lin_test" },
};

function optionsClient(): LinearClientLike {
  return {
    notifications: async () => ({ nodes: [] }),
    issues: async () => ({ nodes: [] }),
    issue: async () => ({ id: "x" }) as never,
    teams: async () => ({
      nodes: [
        {
          id: "team1",
          name: "Growth Team",
          states: async () => ({
            nodes: [
              { id: "s-tri", name: "Triage", type: "triage" },
              { id: "s-todo", name: "Todo", type: "unstarted" },
              { id: "s-prog", name: "In Progress", type: "started" },
              { id: "s-done", name: "Done", type: "completed" },
              { id: "s-cancel", name: "Canceled", type: "canceled" },
            ],
          }),
          members: async () => ({
            nodes: [
              { id: "u1", name: "Alex Montgomery", email: "alex@acme.example" },
              { id: "u2", name: "Felix Rossi" },
              { name: "No Id User" }, // filtered out (no id)
            ],
          }),
        },
      ],
    }),
  };
}

describe("fetchTriageOptions", () => {
  it("returns routable states (no completed/canceled), members with ids, and priorities", async () => {
    const opts = await fetchTriageOptions(optionsClient(), ctx);
    expect(opts.states.map((s) => s.name)).toEqual(["Triage", "Todo", "In Progress"]);
    expect(opts.states.some((s) => s.type === "completed" || s.type === "canceled")).toBe(false);
    expect(opts.members).toEqual([
      { id: "u1", name: "Alex Montgomery" },
      { id: "u2", name: "Felix Rossi" },
    ]);
    expect(opts.priorities).toHaveLength(5);
    expect(opts.priorities[1]).toEqual({ value: 1, label: "Urgent" });
  });
});

/* Teams get renamed, and a lookup by the old name finds nothing. The config
 * can name the KEY, and a missing team is never replaced by another one:
 * that would route tickets against the wrong team's members. */
describe("fetchTriageOptions: which team", () => {
  const team = (id: string, name: string, key: string, member: string) => ({
    id,
    name,
    key,
    states: async () => ({ nodes: [{ id: `${id}-todo`, name: "Todo", type: "unstarted" }] }),
    members: async () => ({ nodes: [{ id: `${id}-u`, name: member }] }),
  });
  const client = (): LinearClientLike =>
    ({
      notifications: async () => ({ nodes: [] }),
      issues: async () => ({ nodes: [] }),
      issue: async () => ({ id: "x" }) as never,
      // Linear lists the newest team first: Recruiting before GRO
      teams: async () => ({ nodes: [team("hire", "Recruiting", "HIRE", "Recruiter"), team("gro", "GRO", "GRO", "max@acme.example")] }),
    }) as unknown as LinearClientLike;
  const withTeam = (triageTeam: string) => ({ ...ctx, config: { ...ctx.config, linear: { ...ctx.config.linear, triageTeam } } });

  it("finds the triage team by its key, or by its name", async () => {
    for (const v of ["GRO", "gro"]) {
      const o = await fetchTriageOptions(client(), withTeam(v));
      expect(o.triageTeamId).toBe("gro");
      expect(o.members.map((m) => m.name)).toEqual(["Max"]);
    }
  });

  it("never falls back to another team when the configured one is gone", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const o = await fetchTriageOptions(client(), withTeam("Growth Team"));
    expect(o.members).toEqual([]);
    expect(o.states).toEqual([]);
    expect(o.teams.map((t) => t.name)).toEqual(["Recruiting", "GRO"]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("not found"));
    warn.mockRestore();
  });
});

describe("triageTeamFilter / isTriageTeam", () => {
  it("filters by key for a key, by name for a name", () => {
    expect(triageTeamFilter("GRO")).toEqual({ key: { eq: "GRO" } });
    expect(triageTeamFilter("Growth Team")).toEqual({
      or: [{ key: { eq: "GROWTH TEAM" } }, { name: { eqIgnoreCase: "Growth Team" } }],
    });
    expect(isTriageTeam({ name: "GRO", key: "GRO" }, "gro")).toBe(true);
    expect(isTriageTeam({ name: "Recruiting", key: "HIRE" }, "GRO")).toBe(false);
    expect(isTriageTeam({ name: "Recruiting", key: "HIRE" }, "")).toBe(false);
  });
});

describe("updateIssueFields", () => {
  it("sends only the provided fields and reports the identifier", async () => {
    const updateIssue = vi.fn(async (_id: string, _input: Record<string, unknown>) => ({
      success: true,
      issue: { identifier: "GRO-14" },
    }));
    const client = {
      notifications: async () => ({ nodes: [] }),
      issues: async () => ({ nodes: [] }),
      issue: async () => ({ id: "x" }) as never,
      updateIssue,
    } as unknown as LinearClientLike;

    const res = await updateIssueFields(client, "issue-1", {
      assigneeId: "u2",
      priority: 2,
      dueDate: "2026-08-01",
    });
    expect(res.ok).toBe(true);
    expect(res.identifier).toBe("GRO-14");
    expect(updateIssue).toHaveBeenCalledWith("issue-1", {
      assigneeId: "u2",
      priority: 2,
      dueDate: "2026-08-01",
    });
  });

  it("refuses to move an issue into a completed/canceled state (never-close rule)", async () => {
    const updateIssue = vi.fn();
    const client = {
      notifications: async () => ({ nodes: [] }),
      issues: async () => ({ nodes: [] }),
      issue: async () => ({ id: "x" }) as never,
      updateIssue,
      workflowState: async (id: string) =>
        id === "s-done" ? { id, name: "Done", type: "completed" } : undefined,
    } as unknown as LinearClientLike;

    const res = await updateIssueFields(client, "issue-1", { stateId: "s-done" });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/does not close or cancel/i);
    expect(updateIssue).not.toHaveBeenCalled();
  });

  it("addIssueComment posts the body and returns the url", async () => {
    const createComment = vi.fn(async (_input: { issueId: string; body: string }) => ({
      success: true,
      comment: { id: "c1", url: "https://linear.app/x/issue/GRO-1#comment-c1" },
    }));
    const client = {
      notifications: async () => ({ nodes: [] }),
      issues: async () => ({ nodes: [] }),
      issue: async () => ({ id: "x" }) as never,
      createComment,
    } as unknown as LinearClientLike;
    const res = await addIssueComment(client, "issue-1", "Rory, please send them the new quote.");
    expect(res.ok).toBe(true);
    expect(res.url).toContain("comment-c1");
    expect(createComment).toHaveBeenCalledWith({
      issueId: "issue-1",
      body: "Rory, please send them the new quote.",
    });
  });

  it("cancelIssue posts the reason then moves to the team's Canceled state", async () => {
    const createComment = vi.fn(async () => ({ success: true }));
    const updateIssue = vi.fn(async () => ({ success: true, issue: { identifier: "GRO-9" } }));
    const client = {
      notifications: async () => ({ nodes: [] }),
      issues: async () => ({ nodes: [] }),
      issue: async () => ({
        id: "issue-9",
        team: {
          id: "team1",
          name: "GRO",
          states: async () => ({
            nodes: [
              { id: "s-tri", name: "Triage", type: "triage" },
              { id: "s-cancel", name: "Canceled", type: "canceled" },
            ],
          }),
        },
      }),
      createComment,
      updateIssue,
    } as unknown as LinearClientLike;

    const res = await cancelIssue(client, "issue-9", "Superseded by GRO-21 and GRO-22, which Cory created.");
    expect(res.ok).toBe(true);
    expect(createComment).toHaveBeenCalledWith({
      issueId: "issue-9",
      body: "Superseded by GRO-21 and GRO-22, which Cory created.",
    });
    expect(updateIssue).toHaveBeenCalledWith("issue-9", { stateId: "s-cancel" });
  });

  it("cancelIssue requires a reason", async () => {
    const client = {
      notifications: async () => ({ nodes: [] }),
      issues: async () => ({ nodes: [] }),
      issue: async () => ({ id: "x" }) as never,
      updateIssue: vi.fn(),
    } as unknown as LinearClientLike;
    const res = await cancelIssue(client, "issue-9", "  ");
    expect(res.ok).toBe(false);
  });

  it("addIssueComment rejects an empty body without calling the API", async () => {
    const createComment = vi.fn();
    const client = {
      notifications: async () => ({ nodes: [] }),
      issues: async () => ({ nodes: [] }),
      issue: async () => ({ id: "x" }) as never,
      createComment,
    } as unknown as LinearClientLike;
    const res = await addIssueComment(client, "issue-1", "   ");
    expect(res.ok).toBe(false);
    expect(createComment).not.toHaveBeenCalled();
  });

  it("allows moving to a working state", async () => {
    const updateIssue = vi.fn(async () => ({ success: true, issue: { identifier: "GRO-1" } }));
    const client = {
      notifications: async () => ({ nodes: [] }),
      issues: async () => ({ nodes: [] }),
      issue: async () => ({ id: "x" }) as never,
      updateIssue,
      workflowState: async (id: string) => ({ id, name: "In Progress", type: "started" }),
    } as unknown as LinearClientLike;

    const res = await updateIssueFields(client, "issue-1", { stateId: "s-prog" });
    expect(res.ok).toBe(true);
    expect(updateIssue).toHaveBeenCalledWith("issue-1", { stateId: "s-prog" });
  });

  /* State and cycle ids are TEAM-SCOPED. Every caller resolves them against
   * the triage team's option list, so "route to Product, stage Backlog" would
   * send GRO's Backlog id with Product's team id in one mutation, and Linear
   * rejects that. */
  const GRO_STATES: Record<string, { id: string; name: string; type: string }> = {
    "g-backlog": { id: "g-backlog", name: "Backlog", type: "backlog" },
    "g-todo": { id: "g-todo", name: "Todo", type: "unstarted" },
  };
  function crossTeamClient(overrides: Record<string, unknown> = {}) {
    const updateIssue = vi.fn(async () => ({ success: true, issue: { identifier: "PROD-77" } }));
    const teamsFilters: unknown[] = [];
    const client = {
      notifications: async () => ({ nodes: [] }),
      issues: async () => ({ nodes: [] }),
      issue: async () => ({ id: "x" }) as never,
      updateIssue,
      workflowState: async (id: string) => GRO_STATES[id],
      teams: async (v?: { filter?: unknown }) => {
        teamsFilters.push(v?.filter);
        return {
          nodes: [
            {
              id: "team-prod",
              name: "Product Team",
              states: async () => ({
                nodes: [
                  { id: "p-backlog", name: "Backlog", type: "backlog" },
                  { id: "p-next", name: "Up Next", type: "unstarted" },
                  { id: "p-done", name: "Done", type: "completed" },
                ],
              }),
              cycles: async () => ({ nodes: [{ id: "p-cycle-9", name: "Cycle 9" }] }),
            },
          ],
        };
      },
      ...overrides,
    } as unknown as LinearClientLike;
    return { client, updateIssue, teamsFilters };
  }

  it("re-resolves a foreign stateId inside the target team by name on a cross-team move", async () => {
    const { client, updateIssue, teamsFilters } = crossTeamClient();
    const res = await updateIssueFields(client, "issue-1", {
      stateId: "g-backlog", // GRO's Backlog
      teamId: "team-prod",
    });
    expect(res.ok).toBe(true);
    expect(updateIssue).toHaveBeenCalledWith("issue-1", {
      stateId: "p-backlog", // Product's Backlog
      teamId: "team-prod",
    });
    expect(teamsFilters[0]).toEqual({ id: { eq: "team-prod" } });
  });

  it("falls back to the same state TYPE when the target team names its stage differently", async () => {
    const { client, updateIssue } = crossTeamClient();
    await updateIssueFields(client, "issue-1", { stateId: "g-todo", teamId: "team-prod" });
    // no "Todo" in Product; "Up Next" is its unstarted stage
    expect(updateIssue).toHaveBeenCalledWith("issue-1", { stateId: "p-next", teamId: "team-prod" });
  });

  it("omits an unmappable stateId so Linear maps the state itself on the move", async () => {
    const { client, updateIssue } = crossTeamClient({
      workflowState: async () => ({ id: "g-review", name: "In Review", type: "started" }),
    });
    await updateIssueFields(client, "issue-1", { stateId: "g-review", teamId: "team-prod" });
    expect(updateIssue).toHaveBeenCalledWith("issue-1", { teamId: "team-prod" });
  });

  it("keeps a stateId that already belongs to the target team", async () => {
    const { client, updateIssue } = crossTeamClient();
    await updateIssueFields(client, "issue-1", { stateId: "p-backlog", teamId: "team-prod" });
    expect(updateIssue).toHaveBeenCalledWith("issue-1", {
      stateId: "p-backlog",
      teamId: "team-prod",
    });
  });

  it("drops a cycle from another team on a cross-team move", async () => {
    const { client, updateIssue } = crossTeamClient();
    await updateIssueFields(client, "issue-1", {
      stateId: "g-backlog",
      teamId: "team-prod",
      cycleId: "growth-cycle-4",
    });
    expect(updateIssue).toHaveBeenCalledWith("issue-1", {
      stateId: "p-backlog",
      teamId: "team-prod",
    });
  });

  it("never maps a cross-team move into a closed state (never-close survives re-resolution)", async () => {
    // the source state is CLOSED; the only name/type matches in the target
    // team are closed too: re-resolution must drop the state, not close the
    // issue in its new team
    const { client, updateIssue } = crossTeamClient({
      workflowState: async (id: string) => ({ id, name: "Done", type: "completed" }),
    });
    const res = await updateIssueFields(client, "issue-1", {
      stateId: "some-done",
      teamId: "team-prod",
    });
    expect(res.ok).toBe(true);
    expect(updateIssue).toHaveBeenCalledWith("issue-1", { teamId: "team-prod" });
  });

  /* The routing model is offered every project in the workspace, so it can pick
   * one that belongs to the Product team only for a GRO issue, with no team
   * change at all. Linear rejects the WHOLE mutation ("Discrepancy between
   * issue team and state, cycle or project"), and Route would apply nothing:
   * not the assignee, not the stage, not the deadline. */
  function issueInTeam(teamId: string, projectIds: string[], stateNodes = GRO_LIKE_STATES) {
    const updateIssue = vi.fn(async () => ({ success: true, issue: { identifier: "GRO-269" } }));
    const client = {
      notifications: async () => ({ nodes: [] }),
      issues: async () => ({ nodes: [] }),
      issue: async () => ({ id: "issue-1", team: { id: teamId, name: "Team" } }),
      updateIssue,
      workflowState: async (id: string) => GRO_STATES[id],
      teams: async () => ({
        nodes: [
          {
            id: teamId,
            name: "Team",
            states: async () => ({ nodes: stateNodes }),
            cycles: async () => ({ nodes: [] }),
            projects: async () => ({ nodes: projectIds.map((id) => ({ id, name: id })) }),
          },
        ],
      }),
    } as unknown as LinearClientLike;
    return { client, updateIssue };
  }
  const GRO_LIKE_STATES = [
    { id: "g-backlog", name: "Backlog", type: "backlog" },
    { id: "g-todo", name: "Todo", type: "unstarted" },
  ];

  it("routes anyway when the suggested project belongs to another team, and says what it dropped", async () => {
    const { client, updateIssue } = issueInTeam("team-gro", ["proj-gro-1", "proj-gro-2"]);
    const res = await updateIssueFields(client, "issue-1", {
      assigneeId: "u-max",
      priority: 3,
      dueDate: "2026-08-14",
      stateId: "g-todo",
      projectId: "proj-product-only", // Product-team project
    });
    expect(res.ok).toBe(true);
    expect(res.dropped).toEqual(["project"]);
    // everything else still landed: losing the project beats losing the route
    expect(updateIssue).toHaveBeenCalledWith("issue-1", {
      assigneeId: "u-max",
      priority: 3,
      dueDate: "2026-08-14",
      stateId: "g-todo",
    });
  });

  it("keeps a project the team is actually allowed to use", async () => {
    const { client, updateIssue } = issueInTeam("team-gro", ["proj-gro-1"]);
    const res = await updateIssueFields(client, "issue-1", { projectId: "proj-gro-1" });
    expect(res.dropped).toBeUndefined();
    expect(updateIssue).toHaveBeenCalledWith("issue-1", { projectId: "proj-gro-1" });
  });

  it("keeps the project when the team's project list cannot be read (no false drops)", async () => {
    const { client, updateIssue } = issueInTeam("team-gro", []);
    await updateIssueFields(client, "issue-1", { projectId: "proj-unknown" });
    expect(updateIssue).toHaveBeenCalledWith("issue-1", { projectId: "proj-unknown" });
  });

  /* The same blind spot for stages: a triage card that lives OUTSIDE the triage
   * team still gets the triage team's state ids from the options list. */
  it("re-resolves a foreign state against the issue's own team when nothing moves teams", async () => {
    const { client, updateIssue } = issueInTeam("team-prod", ["p1"], [
      { id: "p-backlog", name: "Backlog", type: "backlog" },
      { id: "p-next", name: "Up Next", type: "unstarted" },
    ]);
    // "g-todo" is GRO's Todo; this issue is in Product
    await updateIssueFields(client, "issue-1", { stateId: "g-todo" });
    expect(updateIssue).toHaveBeenCalledWith("issue-1", { stateId: "p-next" });
  });

  /* Rewriting the ticket's own words in the same update that routes it. Linear
   * REPLACES title/description, so a blank value must never reach the
   * mutation: it would wipe the field. */
  it("sends a rewritten title and description with the routing", async () => {
    const updateIssue = vi.fn(async () => ({ success: true, issue: { identifier: "GRO-269" } }));
    const client = {
      notifications: async () => ({ nodes: [] }),
      issues: async () => ({ nodes: [] }),
      issue: async () => ({ id: "issue-1" }) as never,
      updateIssue,
    } as unknown as LinearClientLike;
    const res = await updateIssueFields(client, "issue-1", {
      assigneeId: "u-jordan",
      title: "  A/B test: shorter signup form on mobile  ",
      description: "**Goal**\nMeasure how many people finish.",
    });
    expect(res.ok).toBe(true);
    expect(updateIssue).toHaveBeenCalledWith("issue-1", {
      assigneeId: "u-jordan",
      title: "A/B test: shorter signup form on mobile",
      description: "**Goal**\nMeasure how many people finish.",
    });
  });

  /* The card is titled "GRO-269 · A/B test…"; the issue is not. A rewrite that
   * carries the badge back would store the identifier inside the name. */
  it("strips the card's identifier badge from a rewritten title", async () => {
    const updateIssue = vi.fn(async () => ({ success: true, issue: { identifier: "GRO-269" } }));
    const client = {
      notifications: async () => ({ nodes: [] }),
      issues: async () => ({ nodes: [] }),
      issue: async () => ({ id: "issue-1" }) as never,
      updateIssue,
    } as unknown as LinearClientLike;
    await updateIssueFields(client, "issue-1", {
      title: "GRO-269 · A/B test a shorter signup form on mobile/tablet",
    });
    expect(updateIssue).toHaveBeenCalledWith("issue-1", {
      title: "A/B test a shorter signup form on mobile/tablet",
    });
    // a title that merely mentions another ticket mid-sentence is untouched
    await updateIssueFields(client, "issue-1", { title: "Follow up on GRO-210 rollout" });
    expect(updateIssue).toHaveBeenLastCalledWith("issue-1", {
      title: "Follow up on GRO-210 rollout",
    });
  });

  it("refuses to blank the ticket with an empty title or description", async () => {
    const updateIssue = vi.fn(async () => ({ success: true, issue: { identifier: "GRO-1" } }));
    const client = {
      notifications: async () => ({ nodes: [] }),
      issues: async () => ({ nodes: [] }),
      issue: async () => ({ id: "issue-1" }) as never,
      updateIssue,
    } as unknown as LinearClientLike;
    await updateIssueFields(client, "issue-1", { priority: 2, title: "   ", description: "" });
    expect(updateIssue).toHaveBeenCalledWith("issue-1", { priority: 2 });
  });

  it("does not look the issue up when no team-scoped field is being set", async () => {
    const issue = vi.fn(async () => ({ id: "issue-1", team: { id: "team-gro" } }));
    const updateIssue = vi.fn(async () => ({ success: true, issue: { identifier: "GRO-1" } }));
    const client = {
      notifications: async () => ({ nodes: [] }),
      issues: async () => ({ nodes: [] }),
      issue,
      updateIssue,
    } as unknown as LinearClientLike;
    await updateIssueFields(client, "issue-1", { assigneeId: "u1", priority: 2 });
    expect(issue).not.toHaveBeenCalled();
  });

  it("surfaces Linear's own error message instead of throwing a blank 500", async () => {
    const { client } = crossTeamClient({
      updateIssue: vi.fn(async () => {
        throw new Error("Workflow state not found: entity not found");
      }),
    });
    const res = await updateIssueFields(client, "issue-1", { stateId: "g-backlog" });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Workflow state not found/);
  });
});

/* A named stage ("close it", "move to In Review") is resolved inside the
 * issue's own team. Matched against the triage team's OPEN stages instead,
 * "Done" would match nothing and the update would never be sent. */
describe("named stages", () => {
  const PROD = [
    { id: "p-backlog", name: "Backlog", type: "backlog" },
    { id: "p-next", name: "Up Next", type: "unstarted" },
    { id: "p-prog", name: "In Progress", type: "started" },
    { id: "p-review", name: "In Review", type: "started" },
    { id: "p-shipped", name: "Shipped", type: "completed" },
    { id: "p-done", name: "Done", type: "completed" },
    { id: "p-cancel", name: "Canceled", type: "canceled" },
  ];

  it("matches by name, then a contained name, then the kind the word names", () => {
    expect(matchWorkflowState(PROD, "In Review")?.id).toBe("p-review");
    expect(matchWorkflowState(PROD, "review")?.id).toBe("p-review");
    expect(matchWorkflowState(PROD, "закрой")?.id).toBe("p-done"); // Done first among completed
    expect(matchWorkflowState(PROD, "closed")?.id).toBe("p-done");
    expect(matchWorkflowState(PROD, "в работе")?.id).toBe("p-prog");
    expect(matchWorkflowState(PROD, "Todo")?.id).toBe("p-next");
    expect(matchWorkflowState(PROD, "Nope")).toBeUndefined();
    // a team where Blocked comes first among "started", and "In Review "
    // carries a trailing space
    const GRO = [
      { id: "g-blocked", name: "Blocked", type: "started" },
      { id: "g-triage", name: "Triage", type: "triage" },
      { id: "g-review", name: "In Review ", type: "started" },
      { id: "g-prog", name: "In Progress", type: "started" },
      { id: "g-dup", name: "Duplicate", type: "duplicate" },
      { id: "g-done", name: "Done", type: "completed" },
      { id: "g-todo", name: "Todo", type: "unstarted" },
    ];
    expect(matchWorkflowState(GRO, "в работе")?.id).toBe("g-prog");
    expect(matchWorkflowState(GRO, "start")?.id).toBe("g-prog");
    expect(matchWorkflowState(GRO, "In Review")?.id).toBe("g-review");
    expect(matchWorkflowState(GRO, "Blocked")?.id).toBe("g-blocked");
    expect(matchWorkflowState(GRO, "готово")?.id).toBe("g-done");
    expect(matchWorkflowState(PROD, "  ")).toBeUndefined();
  });

  function teamClient(states = PROD) {
    const updateIssue = vi.fn(async () => ({ success: true, issue: { identifier: "PROD-9" } }));
    const client = {
      notifications: async () => ({ nodes: [] }),
      issues: async () => ({ nodes: [] }),
      issue: async () => ({ id: "x", team: { id: "team-prod" } }) as never,
      updateIssue,
      teams: async () => ({ nodes: [{ id: "team-prod", name: "Product", states: async () => ({ nodes: states }) }] }),
    } as unknown as LinearClientLike;
    return { client, updateIssue };
  }

  it("never closes an issue, even when the stage is named", async () => {
    const { client, updateIssue } = teamClient();
    const res = await updateIssueFields(client, "issue-1", { stateRequest: "Done" });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/does not close or cancel/i);
    expect(updateIssue).not.toHaveBeenCalled();
  });

  it("moves to an open stage the triage team does not have", async () => {
    const { client, updateIssue } = teamClient();
    const res = await updateIssueFields(client, "issue-1", { stateRequest: "In Review", assigneeId: "u1" });
    expect(res.ok).toBe(true);
    expect(updateIssue).toHaveBeenCalledWith("issue-1", { assigneeId: "u1", stateId: "p-review" });
  });

  it("says which stages exist instead of silently skipping an unknown one", async () => {
    const { client, updateIssue } = teamClient();
    const res = await updateIssueFields(client, "issue-1", { stateRequest: "Blocked" });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/No stage "Blocked".*In Review/);
    expect(updateIssue).not.toHaveBeenCalled();
  });
});

describe("createLinearIssue", () => {
  it("creates the issue and returns its identifier", async () => {
    const createIssue = vi.fn(async () => ({
      success: true,
      issue: { identifier: "GRO-250", url: "https://linear.app/x/issue/GRO-250" },
    }));
    const client = {
      notifications: async () => ({ nodes: [] }),
      issues: async () => ({ nodes: [] }),
      issue: async () => ({ id: "x" }) as never,
      createIssue,
    } as unknown as LinearClientLike;

    const res = await createLinearIssue(client, {
      teamId: "team1",
      title: "Follow up with Novella on the renewal timeline",
      description: "**Goal**\nAgree the timeline.",
      assigneeId: "u2",
      priority: 2,
      dueDate: "2026-07-25",
    });
    expect(res.ok).toBe(true);
    expect(res.identifier).toBe("GRO-250");
    expect(createIssue).toHaveBeenCalledWith({
      teamId: "team1",
      title: "Follow up with Novella on the renewal timeline",
      description: "**Goal**\nAgree the timeline.",
      assigneeId: "u2",
      priority: 2,
      dueDate: "2026-07-25",
    });
  });

  it("rejects a missing title or team without calling the API", async () => {
    const createIssue = vi.fn();
    const client = {
      notifications: async () => ({ nodes: [] }),
      issues: async () => ({ nodes: [] }),
      issue: async () => ({ id: "x" }) as never,
      createIssue,
    } as unknown as LinearClientLike;
    expect((await createLinearIssue(client, { teamId: "t", title: "  " })).ok).toBe(false);
    expect((await createLinearIssue(client, { teamId: "", title: "x" })).ok).toBe(false);
    expect(createIssue).not.toHaveBeenCalled();
  });
});
