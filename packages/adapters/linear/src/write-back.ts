/* ============================================================
 * Write rules (owner-approved, per-item only, never bulk, never silent):
 * triage edits (assignee/due/priority/stage/team/cycle/project and the
 * ticket's own title/description), comments, notification read-marks, issue
 * creation, and canceling WITH a reason. Every write is gated behind an
 * explicit in-app approval.
 * ============================================================ */

import type { AdapterContext } from "@mission-control/core";
import { CLOSED_STATE_TYPES, isAdapterContext, labelKey } from "@mission-control/core";
import { buildClient, lazy } from "./client";
import type { LinearClientLike } from "./types";

export interface TriagePatch {
  assigneeId?: string | null;
  dueDate?: string | null; // "YYYY-MM-DD" or null to clear
  priority?: number;
  stateId?: string;
  /** a stage the owner NAMED ("Done", "In Review", "started") rather than
   * picked from a list: resolved inside the issue's own team, after any move,
   * by name and then by kind. Ignored when stateId is set. */
  stateRequest?: string;
  teamId?: string; // move to another team
  cycleId?: string | null; // assign to a cycle, or null to clear
  projectId?: string | null; // file under a project, or null to clear
  /** the issue's own text. Linear REPLACES these fields, so a caller must
   * send the complete new value, never a fragment. */
  title?: string;
  description?: string;
}

/* What a named stage means when no stage carries that name: Linear's own
 * state type, the vocabulary every team shares, and the stage to prefer
 * within it. A team can hold several of one type ("Blocked" listed before
 * "In Progress", both "started"), so "started" must not take the first.
 * The words are English and Russian. */
const STAGE_WORDS: [RegExp, string, string][] = [
  [/^(done|close|closed|complete|completed|finished|resolved|shipped|готово|сделано|выполнено|закрыт[аоы]?|закрыть|закрой|закрывай)$/, "completed", "done"],
  [/^(cancel|canceled|cancelled|отмен[её]н[аоы]?|отменить|отмени)$/, "canceled", "canceled"],
  [/^(inprogress|started|start|doing|wip|вработе|вработу|впроцессе)$/, "started", "inprogress"],
  [/^(todo|unstarted|next|upnext|кработе)$/, "unstarted", "todo"],
  [/^(backlog|later|бэклог|беклог|потом)$/, "backlog", "backlog"],
  [/^(triage|триаж)$/, "triage", "triage"],
];

/** The workflow state a spoken or typed stage name means, among one team's
 * states: the exact name, then a name that contains it ("Review" → "In
 * Review"), then the kind its word names ("closed" → the completed stage,
 * "Done" first when a team has several; "wip" → "In Progress", never
 * "Blocked"). */
export function matchWorkflowState<T extends { id: string; name: string; type?: string }>(
  states: readonly T[],
  spoken: string,
): T | undefined {
  const key = labelKey(spoken);
  if (!key) return undefined;
  const exact = states.find((s) => labelKey(s.name) === key);
  if (exact) return exact;
  const partial = states.find((s) => labelKey(s.name).includes(key));
  if (partial) return partial;
  const word = STAGE_WORDS.find(([re]) => re.test(key));
  if (!word) return undefined;
  const [, type, prefer] = word;
  const ofType = states.filter((s) => s.type === type);
  return ofType.find((s) => labelKey(s.name) === prefer) ?? ofType[0];
}

export interface TriageUpdateResult {
  ok: boolean;
  identifier?: string;
  error?: string;
  /** fields left out because they belong to another team: the route still
   * applied, and the card says what it could not carry */
  dropped?: string[];
  /** the stage a stateRequest resolved to, for the card's optimistic status */
  state?: { name: string; type?: string };
}

/** Project ids a team is actually allowed to file issues under. Linear scopes
 * a project to one or more teams, and filing an issue under a project its team
 * cannot see is the "Discrepancy between issue team and state, cycle or
 * project" rejection. */
export async function fetchTeamProjectIds(
  clientOrCtx: LinearClientLike | AdapterContext,
  teamId: string,
): Promise<Set<string>> {
  const client = isAdapterContext(clientOrCtx) ? buildClient(clientOrCtx) : clientOrCtx;
  if (!client.teams) return new Set();
  try {
    const team = (await client.teams({ filter: { id: { eq: teamId } } })).nodes[0];
    if (!team?.projects) return new Set();
    const conn = await team.projects({ first: 100 });
    return new Set(conn.nodes.map((p) => p.id));
  } catch {
    // unknown team, or a client without project support: an empty set means
    // "cannot verify", and every caller treats that as permission
    return new Set();
  }
}

/** Apply a triage patch to one issue. Rejects moves into closed/canceled
 * states (never-close rule).
 *
 * TEAM-SCOPED IDS. Workflow states, cycles and projects all belong to a TEAM
 * in Linear, while every caller resolves them against the triage team's option
 * list. Send one that belongs elsewhere and Linear rejects the WHOLE mutation
 * with "Discrepancy between issue team and state, cycle or project", so the
 * route applies nothing at all, not even the assignee.
 *
 * Two ways to get there:
 *   - the patch MOVES the issue (to another team, with this team's Backlog
 *     id), and
 *   - the patch changes nothing about the team, but the id came from the wrong
 *     team anyway: the model suggests another team's project, or a triage card
 *     that lives outside the triage team gets the triage team's state ids.
 *
 * So every team-scoped field is checked against the EFFECTIVE team (the one
 * the issue will be in after this patch) rather than only on a move. A state
 * is re-resolved inside that team (same name, then same type); a cycle or
 * project that does not belong there is dropped and named in `dropped`. The
 * rest of the route still applies: losing the project is a far smaller failure
 * than losing the assignee, the stage, the priority and the deadline. */
export async function updateIssueFields(
  clientOrCtx: LinearClientLike | AdapterContext,
  issueId: string,
  patch: TriagePatch,
  maybeCtx?: AdapterContext,
): Promise<TriageUpdateResult> {
  void maybeCtx; // accepted for call-shape symmetry with the other writers
  const client = isAdapterContext(clientOrCtx) ? buildClient(clientOrCtx) : clientOrCtx;

  let stateId = patch.stateId;
  let cycleId = patch.cycleId;
  let projectId = patch.projectId;
  const dropped: string[] = [];

  // The team this issue ends up in. Without a move it is the issue's own team,
  // which is NOT necessarily the triage team the ids were resolved against.
  let teamId = patch.teamId;
  const stateRequest = stateId ? undefined : patch.stateRequest?.trim() || undefined;
  let resolvedState: { name: string; type?: string } | undefined;
  if (!teamId && (stateId || stateRequest || cycleId || projectId)) {
    try {
      teamId = (await lazy((await client.issue(issueId)).team))?.id;
    } catch {
      /* cannot read the issue: fall through and let Linear judge */
    }
  }

  // Resolve the target team ONCE. Remember the effective state's type when the
  // fetched list proves it, and fall back to the workflowState guard only when
  // it stays unknown.
  let stateTypeKnown: string | undefined;
  if (teamId && (stateId || stateRequest || cycleId || projectId)) {
    const target = client.teams
      ? (await client.teams({ filter: { id: { eq: teamId } } })).nodes[0]
      : undefined;
    if (target && stateRequest) {
      // a named stage: the issue's own team decides what it means. An unknown
      // one is an error the person sees, never a silently skipped update.
      const states = target.states ? (await target.states({ first: 50 })).nodes : [];
      const st = matchWorkflowState(states, stateRequest);
      if (!st) {
        const names = states.map((x) => x.name).join(", ");
        return { ok: false, error: `No stage "${stateRequest}" in this issue's team${names ? ` (it has: ${names})` : ""}` };
      }
      stateId = st.id;
      stateTypeKnown = st.type;
      resolvedState = { name: st.name, ...(st.type ? { type: st.type } : {}) };
    }
    if (target && stateId && !resolvedState) {
      const states = target.states ? (await target.states({ first: 50 })).nodes : [];
      const own = states.find((s) => s.id === stateId);
      if (own) {
        stateTypeKnown = own.type;
      } else if (states.length) {
        const source = client.workflowState
          ? await client.workflowState(stateId).catch(() => undefined)
          : undefined;
        const open = states.filter((s) => !CLOSED_STATE_TYPES.has(s.type ?? ""));
        const match = source
          ? (open.find((s) => labelKey(s.name) === labelKey(source.name)) ??
            open.find((s) => s.type === source.type))
          : undefined;
        // no equivalent stage in that team → omit stateId entirely and let
        // Linear map the state itself
        stateId = match?.id;
        stateTypeKnown = match?.type; // from the open list — never closed
        if (!stateId) dropped.push("stage");
      }
    }
    if (target && cycleId) {
      const cycles = target.cycles ? (await target.cycles({ first: 16 })).nodes : [];
      if (!cycles.some((c) => c.id === cycleId)) {
        cycleId = undefined;
        dropped.push("cycle");
      }
    }
    if (target && projectId && target.projects) {
      // same rule as fetchTeamProjectIds: an empty/unreadable list means
      // "cannot verify", and only a positive exclusion drops the project
      const allowed = await target
        .projects({ first: 100 })
        .then((c) => new Set(c.nodes.map((p) => p.id)))
        .catch(() => new Set<string>());
      if (allowed.size && !allowed.has(projectId)) {
        projectId = undefined;
        dropped.push("project");
      }
    } else if (!target && projectId) {
      const allowed = await fetchTeamProjectIds(client, teamId);
      if (allowed.size && !allowed.has(projectId)) {
        projectId = undefined;
        dropped.push("project");
      }
    }
  }

  // guard: a stateId must never resolve to a completed/canceled workflow
  // state. Canceling goes through cancelIssue, which requires a reason.
  if (stateId && stateTypeKnown && CLOSED_STATE_TYPES.has(stateTypeKnown)) {
    return {
      ok: false,
      error: "This app does not close or cancel issues — pick a working stage.",
    };
  }
  if (stateId && !stateTypeKnown && client.workflowState) {
    try {
      const st = await client.workflowState(stateId);
      if (st && CLOSED_STATE_TYPES.has(st.type ?? "")) {
        return {
          ok: false,
          error: "This app does not close or cancel issues — pick a working stage.",
        };
      }
    } catch {
      /* if we can't verify, fall through: Linear still enforces its own rules */
    }
  }

  const input: Record<string, unknown> = {};
  if (patch.assigneeId !== undefined) input.assigneeId = patch.assigneeId;
  if (patch.dueDate !== undefined) input.dueDate = patch.dueDate;
  if (patch.priority !== undefined) input.priority = patch.priority;
  // an empty title or description would WIPE the field; only a real value is
  // ever a rewrite, and the caller's approval step is what authorized it.
  // The leading "ENG-12 · " badge is the CARD's, never part of the issue's
  // name: storing it would put the identifier inside the title, twice.
  const title = patch.title?.trim().replace(/^[A-Z][A-Z0-9]*-\d+\s*[·:—–-]\s*/, "");
  if (title) input.title = title;
  if (patch.description?.trim()) input.description = patch.description;
  if (stateId !== undefined) input.stateId = stateId;
  if (patch.teamId !== undefined) input.teamId = patch.teamId;
  if (cycleId !== undefined) input.cycleId = cycleId;
  if (projectId !== undefined) input.projectId = projectId;
  if (Object.keys(input).length === 0) return { ok: false, error: "Nothing to update" };

  if (!client.updateIssue) throw new Error("linear client does not support updates");
  try {
    const res = await client.updateIssue(issueId, input);
    const issue = await lazy(res?.issue);
    return {
      ok: res?.success ?? true,
      identifier: issue?.identifier,
      ...(dropped.length ? { dropped } : {}),
      ...(resolvedState ? { state: resolvedState } : {}),
    };
  } catch (e) {
    // Linear's GraphQL errors are precise ("State not found", "Project is not
    // shared with the team…"), so surface them instead of a blank 500
    return { ok: false, error: e instanceof Error ? e.message : "Linear rejected the update" };
  }
}

/** Post a comment on an issue. A caller must post only text the owner
 * approved on screen. */
export async function addIssueComment(
  clientOrCtx: LinearClientLike | AdapterContext,
  issueId: string,
  body: string,
  maybeCtx?: AdapterContext,
): Promise<{ ok: boolean; url?: string; error?: string }> {
  const client = isAdapterContext(clientOrCtx) ? buildClient(clientOrCtx) : clientOrCtx;
  void maybeCtx;
  if (!body.trim()) return { ok: false, error: "Empty comment" };
  if (!client.createComment) throw new Error("linear client does not support comments");
  const res = await client.createComment({ issueId, body });
  const comment = await lazy(res?.comment);
  return { ok: res?.success ?? true, url: comment?.url };
}

/** "Done" for a Linear inbox item: archive it, which is what Linear's own
 * Done does. Reading alone leaves the notification sitting in the Linear
 * inbox list, so the inbox there never empties however much is handled
 * here. Per id: if archive is refused (or the client cannot archive), the
 * notification is at least marked read. */
export async function archiveNotifications(
  clientOrCtx: LinearClientLike | AdapterContext,
  notificationIds: string[],
): Promise<{ ok: boolean; archived: number; readOnly: number }> {
  const client = isAdapterContext(clientOrCtx) ? buildClient(clientOrCtx) : clientOrCtx;
  let archived = 0;
  let readOnly = 0;
  const readAt = new Date().toISOString();
  for (const id of notificationIds) {
    try {
      if (client.notificationArchive && (await client.notificationArchive(id)).success !== false) {
        archived++;
        continue;
      }
    } catch {
      /* fall through to a plain read-mark */
    }
    try {
      if (client.notificationUpdate) {
        await client.notificationUpdate(id, { readAt });
        readOnly++;
      }
    } catch {
      /* already gone — fine */
    }
  }
  return { ok: true, archived, readOnly };
}

/** "Wait" for a Linear inbox item: snooze it there until the same moment, so
 * both inboxes agree on when it comes back. */
export async function snoozeNotifications(
  clientOrCtx: LinearClientLike | AdapterContext,
  notificationIds: string[],
  untilMs: number,
): Promise<{ ok: boolean; snoozed: number }> {
  const client = isAdapterContext(clientOrCtx) ? buildClient(clientOrCtx) : clientOrCtx;
  if (!client.notificationUpdate || !notificationIds.length || !(untilMs > Date.now())) {
    return { ok: true, snoozed: 0 };
  }
  const snoozedUntilAt = new Date(untilMs).toISOString();
  let snoozed = 0;
  for (const id of notificationIds) {
    try {
      await client.notificationUpdate(id, { snoozedUntilAt });
      snoozed++;
    } catch {
      /* gone — fine */
    }
  }
  return { ok: true, snoozed };
}

/** Undo here puts the Linear side back: unarchive and unsnooze. Both are
 * no-ops on a notification that was neither, so this needs no record of
 * which one the undone decision did. */
export async function restoreNotifications(
  clientOrCtx: LinearClientLike | AdapterContext,
  notificationIds: string[],
): Promise<{ ok: boolean; restored: number }> {
  const client = isAdapterContext(clientOrCtx) ? buildClient(clientOrCtx) : clientOrCtx;
  let restored = 0;
  for (const id of notificationIds) {
    let touched = false;
    try {
      if (client.notificationUnarchive && (await client.notificationUnarchive(id)).success) touched = true;
    } catch {
      /* was not archived */
    }
    try {
      if (client.notificationUpdate) {
        await client.notificationUpdate(id, { snoozedUntilAt: null });
        touched = true;
      }
    } catch {
      /* was not snoozed */
    }
    if (touched) restored++;
  }
  return { ok: true, restored };
}

export interface CreateIssueInput {
  teamId: string;
  title: string;
  description?: string;
  assigneeId?: string;
  priority?: number;
  dueDate?: string; // "YYYY-MM-DD"
  cycleId?: string;
}

/** Create a new issue, only after the owner approves the drafted
 * title/description. The team's default
 * state applies, so new issues land in Triage where enabled. */
export async function createLinearIssue(
  clientOrCtx: LinearClientLike | AdapterContext,
  input: CreateIssueInput,
  maybeCtx?: AdapterContext,
): Promise<{ ok: boolean; identifier?: string; url?: string; error?: string }> {
  const client = isAdapterContext(clientOrCtx) ? buildClient(clientOrCtx) : clientOrCtx;
  void maybeCtx;
  if (!input.title.trim()) return { ok: false, error: "A title is required" };
  if (!input.teamId) return { ok: false, error: "A team is required" };
  if (!client.createIssue) throw new Error("linear client does not support issue creation");
  const res = await client.createIssue({
    teamId: input.teamId,
    title: input.title.trim(),
    ...(input.description ? { description: input.description } : {}),
    ...(input.assigneeId ? { assigneeId: input.assigneeId } : {}),
    ...(input.priority !== undefined ? { priority: input.priority } : {}),
    ...(input.dueDate ? { dueDate: input.dueDate } : {}),
    ...(input.cycleId ? { cycleId: input.cycleId } : {}),
  });
  const issue = await lazy(res?.issue);
  return {
    ok: res?.success ?? true,
    identifier: issue?.identifier,
    url: issue?.url ?? undefined,
  };
}

/** Cancel a triage ticket WITH A REASON. Posts
 * the reason as a comment first (so the WHY is recorded on the issue),
 * then moves it to the team's Canceled workflow state. */
export async function cancelIssue(
  clientOrCtx: LinearClientLike | AdapterContext,
  issueId: string,
  reason: string,
  maybeCtx?: AdapterContext,
): Promise<{ ok: boolean; error?: string }> {
  const client = isAdapterContext(clientOrCtx) ? buildClient(clientOrCtx) : clientOrCtx;
  void maybeCtx;
  if (!reason.trim()) return { ok: false, error: "A cancellation reason is required" };
  if (!client.updateIssue) throw new Error("linear client does not support updates");

  // record the reason on the issue
  if (client.createComment) {
    await client.createComment({ issueId, body: reason });
  }

  // resolve the Canceled state for this issue's team
  const issue = await client.issue(issueId);
  const team = await lazy(issue.team);
  let canceledId: string | undefined;
  if (team?.states) {
    const conn = await team.states({ first: 50 });
    canceledId = conn.nodes.find((s) => s.type === "canceled")?.id;
  }
  if (!canceledId) {
    return { ok: false, error: "Couldn't find a Canceled state for this team — reason was posted as a comment" };
  }
  const res = await client.updateIssue(issueId, { stateId: canceledId });
  return { ok: res?.success ?? true };
}

