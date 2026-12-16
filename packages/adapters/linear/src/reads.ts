/* ============================================================
 * Read-only lookups: the in-card issue detail, the triage options every
 * routing surface resolves names against, the workspace roster, search, and
 * the team-workload snapshot the routing prompt is grounded in.
 * ============================================================ */

import type { AdapterContext, IssueNow, Msg, TeamMember } from "@mission-control/core";
import {
  CLOSED_STATE_TYPES,
  imageUrls,
  isAdapterContext,
  LINEAR_PRIORITIES,
  stripMd,
} from "@mission-control/core";
import { buildClient, DAY_MS, isTriageTeam, lazy, nameOf, ownerLinearEmail, toMs } from "./client";
import { createLinearRaw, createResolvedLinearClient, type RawRequest } from "./resolved-client";
import type {
  LinearAttachmentNode,
  LinearClientLike,
  LinearCommentNode,
  LinearConnectionLike,
  LinearCycleNode,
  LinearUserRef,
  LinearWorkflowStateNode,
} from "./types";

/** A comment as the card shows it: the plain text (for search and the
 * brief), the original markdown (to render), and its place in a thread. */
export type IssueComment = Msg & { id?: string; parentId?: string; md?: string };

/** A change in the issue's activity: status, assignee, priority, title. */
export interface IssueEvent {
  ts: number;
  by: string;
  text: string;
}

export interface IssueDetail {
  description: string;
  /** every comment the card can show (the newest 100), oldest first */
  comments: IssueComment[];
  /** status, assignee, priority and title changes (the newest 50), oldest first */
  events?: IssueEvent[];
  children?: { identifier: string; title: string; state: string; url: string }[];
  attachments: { title: string; url: string }[];
}

/* The whole task in one request, the way Linear shows it: description, the
 * full discussion, and the activity, so nobody has to open Linear to read it.
 * Linear lists connections NEWEST FIRST, so `first: N` is the newest N and
 * `last: N` is the oldest N. */
const ISSUE_DETAIL_QUERY = `
query IssueDetail($id: String!) {
  issue(id: $id) {
    description
    comments(first: 100) {
      nodes { id body createdAt parent { id } user { name displayName email } botActor { name } }
    }
    history(first: 50) {
      nodes {
        createdAt
        actor { name displayName } botActor { name }
        fromState { name } toState { name }
        fromAssignee { name displayName } toAssignee { name displayName }
        fromPriority toPriority
        fromTitle toTitle
      }
    }
    children(first: 25) { nodes { identifier title url state { name } } }
    attachments(first: 25) { nodes { title url } }
  }
}`;

type RawName = { name?: string; displayName?: string } | null | undefined;
interface RawIssueDetail {
  issue?: {
    description?: string | null;
    comments?: {
      nodes: {
        id?: string;
        body: string;
        createdAt: string;
        parent?: { id?: string } | null;
        user?: LinearUserRef | null;
        botActor?: { name?: string } | null;
      }[];
    };
    history?: {
      nodes: {
        createdAt: string;
        actor?: RawName;
        botActor?: { name?: string } | null;
        fromState?: { name?: string } | null;
        toState?: { name?: string } | null;
        fromAssignee?: RawName;
        toAssignee?: RawName;
        fromPriority?: number | null;
        toPriority?: number | null;
        fromTitle?: string | null;
        toTitle?: string | null;
      }[];
    };
    children?: { nodes: { identifier: string; title: string; url: string; state?: { name?: string } | null }[] };
    attachments?: { nodes: LinearAttachmentNode[] };
  } | null;
}

const PRIORITY_NAME = ["No priority", "Urgent", "High", "Medium", "Low"];
const display = (u: RawName) => u?.displayName || u?.name || "";

/** One history entry in words, or null when it changed nothing worth reading
 * (a label shuffle, a cycle move): those stay in Linear. */
export function historyLine(h: NonNullable<NonNullable<RawIssueDetail["issue"]>["history"]>["nodes"][number]): IssueEvent | null {
  const by = display(h.actor) || h.botActor?.name || "Someone";
  const parts: string[] = [];
  if (h.toState?.name && h.toState.name !== h.fromState?.name) parts.push(`moved it to ${h.toState.name}`);
  if (h.toAssignee !== undefined && display(h.toAssignee) !== display(h.fromAssignee)) {
    parts.push(display(h.toAssignee) ? `assigned it to ${display(h.toAssignee)}` : "unassigned it");
  }
  if (typeof h.toPriority === "number" && h.toPriority !== h.fromPriority) {
    parts.push(`set priority to ${PRIORITY_NAME[h.toPriority] ?? h.toPriority}`);
  }
  if (h.toTitle && h.fromTitle && h.toTitle !== h.fromTitle) parts.push(`renamed it to "${h.toTitle}"`);
  if (!parts.length) return null;
  return { ts: toMs(h.createdAt), by, text: parts.join(", ") };
}

/** The in-card issue detail in ONE GraphQL request. Through the SDK it takes
 * the issue, then its comments and attachments, then one request per comment
 * for its author: dozens of round trips every time a Linear card opens. */
export async function fetchIssueDetailRaw(
  raw: RawRequest,
  issueId: string,
  ownerEmail?: string,
): Promise<IssueDetail> {
  const { data } = await raw(ISSUE_DETAIL_QUERY, { id: issueId });
  const issue = (data as RawIssueDetail | undefined)?.issue;
  if (!issue) throw new Error(`linear: issue ${issueId} not found`);
  return issueDetailOf(issue, ownerEmail);
}

/** The pure half of fetchIssueDetailRaw, tested. */
export function issueDetailOf(issue: NonNullable<RawIssueDetail["issue"]>, ownerEmail?: string): IssueDetail {
  const comments: IssueComment[] = (issue.comments?.nodes ?? [])
    .map((c) => {
      const author = c.user ?? (c.botActor?.name ? { name: c.botActor.name } : undefined);
      return {
        ...commentMsg(c, author ?? undefined, ownerEmail),
        ...(c.id ? { id: c.id } : {}),
        ...(c.parent?.id ? { parentId: c.parent.id } : {}),
        md: c.body,
      };
    })
    .filter((c) => c.text.trim() || (c.images?.length ?? 0) > 0);
  comments.sort((a, b) => a.ts - b.ts);
  const events = (issue.history?.nodes ?? [])
    .map(historyLine)
    .filter((e): e is IssueEvent => !!e)
    .sort((a, b) => a.ts - b.ts);
  return {
    description: issue.description ?? "",
    comments,
    events,
    children: (issue.children?.nodes ?? []).map((n) => ({ identifier: n.identifier, title: n.title, url: n.url, state: n.state?.name ?? "" })),
    attachments: (issue.attachments?.nodes ?? []).map((a) => ({ title: a.title, url: a.url })),
  };
}

function commentMsg(c: { body: string; createdAt: string | Date }, user: LinearUserRef | undefined, ownerEmail?: string): Msg {
  const email = user?.email?.toLowerCase();
  // pull the image URLs out BEFORE stripMd turns them into "[img]": the card
  // shows these inline next to the discussion
  const images = imageUrls(c.body);
  return {
    from: nameOf(user),
    me: !!(ownerEmail && email === ownerEmail),
    ts: toMs(c.createdAt),
    text: stripMd(c.body),
    ...(images.length ? { images } : {}),
  };
}

const ISSUE_NOW_QUERY = `
query IssueNow($id: String!) {
  issue(id: $id) {
    priority
    state { name type }
    assignee { name displayName email }
    project { name }
  }
}`;

/** The issue's routing as it stands right now, in one request: what the app
 * compares a plan with before writing, and learns from after the owner
 * handled the ticket in Linear. */
export async function fetchIssueNow(raw: RawRequest, issueId: string): Promise<IssueNow> {
  const { data } = await raw(ISSUE_NOW_QUERY, { id: issueId });
  const issue = (data as { issue?: {
    priority?: number | null;
    state?: { name?: string; type?: string } | null;
    assignee?: { name?: string; displayName?: string; email?: string } | null;
    project?: { name?: string } | null;
  } | null } | undefined)?.issue;
  if (!issue) throw new Error(`linear: issue ${issueId} not found`);
  const a = issue.assignee;
  return {
    ...(issue.state?.name ? { state: issue.state.name.trim() } : {}),
    ...(issue.state?.type ? { stateType: issue.state.type } : {}),
    assignee: a ? [a.name, a.displayName, a.email].filter((x): x is string => !!x) : [],
    ...(typeof issue.priority === "number" ? { priority: issue.priority } : {}),
    ...(issue.project?.name ? { project: issue.project.name } : {}),
  };
}

export async function fetchIssueDetail(
  clientOrCtx: LinearClientLike | AdapterContext,
  issueId: string,
  maybeCtx?: AdapterContext,
): Promise<IssueDetail> {
  const ctx = isAdapterContext(clientOrCtx) ? clientOrCtx : maybeCtx;
  const ownerEmail = ctx ? ownerLinearEmail(ctx) : undefined;
  // with credentials, the one-request path; a client (the contract tests'
  // fake) goes through its relations
  if (isAdapterContext(clientOrCtx)) return fetchIssueDetailRaw(createLinearRaw(clientOrCtx), issueId, ownerEmail);
  const client = clientOrCtx;

  const issue = await client.issue(issueId);
  const [commentsConn, attachmentsConn] = await Promise.all([
    issue.comments
      ? issue.comments({ first: 50 })
      : Promise.resolve({ nodes: [] as LinearCommentNode[] }),
    issue.attachments
      ? issue.attachments({ first: 25 })
      : Promise.resolve({ nodes: [] as LinearAttachmentNode[] }),
  ]);

  const comments: Msg[] = await Promise.all(
    commentsConn.nodes.map(async (c) => commentMsg(c, await lazy(c.user), ownerEmail)),
  );
  comments.sort((a, b) => a.ts - b.ts);

  return {
    description: issue.description ?? "",
    comments,
    attachments: attachmentsConn.nodes.map((a) => ({ title: a.title, url: a.url })),
  };
}

/* ------------------------------------------------------------
 * The options every routing surface resolves names against. The stage
 * list excludes completed and canceled states: nothing in the app closes an
 * issue (updateIssueFields refuses).
 * ---------------------------------------------------------- */

export interface TriageOption {
  id: string;
  name: string;
  type?: string;
}
export interface TriageProjectOption {
  id: string;
  name: string;
  /** first lines of the project brief: routing "by meaning" needs it */
  description?: string;
}

export interface TriageOptions {
  states: TriageOption[]; // routable workflow states (no completed/canceled)
  members: TriageOption[]; // { id, name }
  priorities: readonly { value: number; label: string }[];
  teams: TriageOption[]; // all teams, for moving a ticket to another one
  cycles: TriageOption[]; // triage team's cycles (id, label)
  /** active workspace projects a task can be filed under */
  projects: TriageProjectOption[];
  /** the configured triage team, when Linear has it */
  triageTeamId?: string;
}

/** re-exported from core so the adapter, the scorer and the client all read
 * one definition (see contracts.ts) */
const PRIORITIES = LINEAR_PRIORITIES;

/** Options for the triage editor: the triage team's routable states +
 * members + the fixed Linear priority scale. */
export async function fetchTriageOptions(
  clientOrCtx: LinearClientLike | AdapterContext,
  maybeCtx?: AdapterContext,
): Promise<TriageOptions> {
  const ctx = isAdapterContext(clientOrCtx) ? clientOrCtx : maybeCtx;
  const client = isAdapterContext(clientOrCtx) ? buildClient(clientOrCtx) : clientOrCtx;
  if (!ctx) throw new Error("fetchTriageOptions needs an AdapterContext");

  if (!client.teams) throw new Error("linear client does not support team queries");
  // all teams (for theme re-routing) + locate the triage team for its
  // states / members / cycles; active projects ride along for routing
  const [allTeamsConn, projectsConn] = await Promise.all([
    client.teams({ first: 50 }),
    client.projects
      ? client.projects({
          first: 50,
          filter: { state: { in: ["planned", "started"] } },
        }).catch(() => ({ nodes: [] }))
      : Promise.resolve({ nodes: [] }),
  ]);
  const projects: TriageProjectOption[] = projectsConn.nodes.map((p) => ({
    id: p.id,
    name: p.name,
    ...(p.description ? { description: stripMd(p.description).slice(0, 200) } : {}),
  }));
  const teams: TriageOption[] = allTeamsConn.nodes.map((t) => ({ id: t.id, name: t.name }));
  // no fallback to "the first team": that silently routes tickets against
  // another team's members. A workspace with one team has nothing to confuse.
  const configured = ctx.config.linear.triageTeam.trim();
  const nodes = allTeamsConn.nodes;
  const team = configured
    ? nodes.find((t) => isTriageTeam(t, configured))
    : nodes.length === 1 ? nodes[0] : undefined;
  if (!team) {
    if (configured) {
      console.warn(`[linear] triage team "${configured}" not found among ${nodes.map((t) => t.key ?? t.name).join(", ")}`);
    }
    return { states: [], members: [], priorities: PRIORITIES, teams, cycles: [], projects };
  }
  const triageTeamId = team.id;

  const [statesConn, membersConn, cyclesConn] = await Promise.all([
    team.states
      ? team.states({ first: 50 })
      : Promise.resolve<LinearConnectionLike<LinearWorkflowStateNode>>({ nodes: [] }),
    team.members
      ? team.members({ first: 100 })
      : Promise.resolve<LinearConnectionLike<LinearUserRef>>({ nodes: [] }),
    team.cycles
      ? team.cycles({ first: 16 })
      : Promise.resolve<LinearConnectionLike<LinearCycleNode>>({ nodes: [] }),
  ]);

  const states: TriageOption[] = statesConn.nodes
    .filter((s) => !CLOSED_STATE_TYPES.has(s.type ?? ""))
    .map((s) => ({ id: s.id, name: s.name, type: s.type }));
  const members: TriageOption[] = membersConn.nodes
    .filter((m): m is LinearUserRef & { id: string } => typeof m.id === "string")
    .map((m) => ({ id: m.id, name: nameOf(m) }));
  const cycles: TriageOption[] = cyclesConn.nodes.map((c) => ({
    id: c.id,
    name: c.name || (c.number != null ? `Cycle ${c.number}` : "Cycle"),
  }));
  return { states, members, priorities: PRIORITIES, teams, cycles, projects, triageTeamId };
}

/** App/integration accounts (Slack, Codex, …) live in the same users list as
 * people; their emails always end in a linear.app domain
 * ("…@oauthapp.linear.app", "…@integration.linear.app"). */
function isLinearAppAccount(email: string): boolean {
  return /@[\w.-]*linear\.app$/i.test(email);
}

/**
 * The workspace's PEOPLE (active, non-integration), for the team directory.
 * `url` comes from the API verbatim: profile url keys can differ from the
 * visible name (max@acme.example can live at /profiles/max7), so hand-building the
 * URL from a name would produce mentions pointing at nobody.
 */
export async function fetchWorkspaceUsers(
  clientOrCtx: LinearClientLike | AdapterContext,
): Promise<TeamMember[]> {
  const client = isAdapterContext(clientOrCtx) ? buildClient(clientOrCtx) : clientOrCtx;
  if (!client.users) throw new Error("linear client does not support user queries");
  // paginated: person #101 must be taggable too (5 pages = 500 people)
  const nodes: LinearUserRef[] = [];
  let after: string | null | undefined;
  for (let page = 0; page < 5; page++) {
    const conn = await client.users({
      first: 100,
      filter: { active: { eq: true } },
      ...(after ? { after } : {}),
    });
    nodes.push(...conn.nodes);
    if (!conn.pageInfo?.hasNextPage || !conn.pageInfo.endCursor) break;
    after = conn.pageInfo.endCursor;
  }
  return nodes
    .filter(
      (u): u is LinearUserRef & { id: string; email: string; url: string } =>
        typeof u.id === "string" &&
        typeof u.email === "string" &&
        typeof u.url === "string" &&
        u.active !== false &&
        !isLinearAppAccount(u.email),
    )
    .map((u) => ({
      id: u.id,
      name: u.name ?? u.email,
      displayName: u.displayName ?? "",
      email: u.email.toLowerCase(),
      url: u.url,
    }));
}

export interface MemberWorkload {
  email: string;
  name: string;
  /** open (triage/backlog/unstarted/started) issues touched in the window */
  active: number;
  /** newest first, capped: what this person is working on */
  recent: { title: string; project?: string }[];
}

/**
 * Who works on what, from Linear itself: one query over recently-updated
 * assigned issues, grouped per assignee. This is the evidence the routing
 * suggester matches a new task against: current work, not a static role
 * sheet that drifts.
 */
export async function fetchTeamWorkload(
  clientOrCtx: LinearClientLike | AdapterContext,
  windowDays = 30,
): Promise<MemberWorkload[]> {
  // MUST be the resolved client: 200 issues through the SDK's lazy
  // assignee/project relations is 400 extra GraphQL requests; the resolved
  // client answers in ONE flat query
  const client = isAdapterContext(clientOrCtx)
    ? createResolvedLinearClient(clientOrCtx)
    : clientOrCtx;
  const gte = new Date(Date.now() - windowDays * DAY_MS).toISOString();
  const conn = await client.issues({
    first: 200,
    includeArchived: false,
    filter: {
      assignee: { null: false },
      updatedAt: { gte },
      state: { type: { in: ["triage", "backlog", "unstarted", "started"] } },
    },
  });
  const byMember = new Map<string, MemberWorkload & { newest: number }>();
  for (const issue of conn.nodes) {
    const [assignee, project] = await Promise.all([lazy(issue.assignee), lazy(issue.project)]);
    const email = (assignee?.email ?? "").toLowerCase();
    if (!email) continue;
    let m = byMember.get(email);
    if (!m) {
      m = { email, name: nameOf(assignee), active: 0, recent: [], newest: 0 };
      byMember.set(email, m);
    }
    m.active++;
    m.recent.push({
      title: `${issue.identifier} ${issue.title}`.slice(0, 90),
      ...(project?.name ? { project: project.name } : {}),
    });
    m.newest = Math.max(m.newest, toMs(issue.updatedAt));
  }
  return [...byMember.values()]
    .sort((a, b) => b.newest - a.newest)
    .map(({ newest: _n, ...m }) => ({ ...m, recent: m.recent.slice(0, 6) }));
}
