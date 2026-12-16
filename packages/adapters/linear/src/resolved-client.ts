/* ============================================================
 * Resolved read client. The SDK's lazy relations turn every sweep into
 * an N+1 avalanche (each issue.state/assignee/… is its own GraphQL
 * request, enough calls per sweep to rate-limit the API key).
 * This client answers the sweep's THREE read lanes with one raw query
 * each, returning plain pre-resolved nodes; `comments` is a closure
 * backed by a micro-batcher so a whole sweep's comment lookups collapse
 * into a single query. Writes delegate to the SDK untouched.
 * ============================================================ */

import { LinearClient } from "@linear/sdk";
import type { AdapterContext } from "@mission-control/core";
import { classifySyncError } from "@mission-control/core";
import type {
  LinearClientLike,
  LinearCommentNode,
  LinearConnectionLike,
  LinearIssueNode,
  LinearIssuesVariables,
  LinearNotificationNode,
  LinearNotificationsVariables,
  LinearUserRef,
} from "./types";

export type RawRequest = (
  query: string,
  variables?: Record<string, unknown>,
) => Promise<{ data?: unknown }>;

/** Total budget for one client's lifetime. LinearClientOptions extends
 * RequestInit, so `signal` is the only deadline hook the SDK exposes, and a
 * client is built per sweep (or per request handler), so a lifetime budget is
 * effectively a sweep budget. Without it a hung GraphQL call holds the cron
 * invocation until the platform kills it, taking every other user with it. */
const SWEEP_BUDGET_MS = 60_000;
export function sweepBudgetSignal(): AbortSignal {
  return AbortSignal.timeout(SWEEP_BUDGET_MS);
}

const ISSUE_FIELDS = `
fragment IssueFields on Issue {
  id identifier title description url dueDate priority updatedAt createdAt
  state { id name type }
  assignee { id name displayName email }
  creator { id name displayName email }
  project { name }
  team { id name }
  parent { identifier }
  labels(first: 10) { nodes { name } }
}`;

/* title/subtitle/url/isLinearActor live on the Notification INTERFACE, so every
 * concrete type (pull request, project, document, customer need…) carries them:
 * that is what lets the sweep represent a non-issue notification instead of
 * dropping it. pageInfo drives the unread walk (the API has no unread filter). */
const NOTIFICATIONS_QUERY = `
query SweepNotifications($first: Int!, $after: String, $filter: NotificationFilter) {
  notifications(first: $first, after: $after, filter: $filter) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id type createdAt readAt snoozedUntilAt title subtitle url isLinearActor
      actor { id name displayName email }
      ... on IssueNotification {
        issue { ...IssueFields }
        comment { body }
      }
    }
  }
}
${ISSUE_FIELDS}`;

const ISSUES_QUERY = `
query SweepIssues($first: Int!, $filter: IssueFilter) {
  issues(first: $first, filter: $filter) {
    nodes { ...IssueFields }
  }
}
${ISSUE_FIELDS}`;

/* Linear lists a connection NEWEST FIRST, so `first: N` is the newest N.
 * `last: N` is the OLDEST N: a brief built from those never sees the later
 * decisions. 20 per issue keeps a 50-issue chunk near 2,800 complexity points (limit 10,000 per query, 3,000,000 per hour). */
export const SWEEP_COMMENTS = 20;
const COMMENT_CHUNK = 50;
const COMMENTS_QUERY = `
query SweepComments($ids: [ID!]!, $first: Int!) {
  issues(filter: { id: { in: $ids } }, first: $first) {
    nodes {
      id
      comments(first: ${SWEEP_COMMENTS}) { nodes { id body createdAt user { id name displayName email } } }
    }
  }
}`;

interface RawIssue {
  id: string;
  identifier: string;
  title: string;
  description?: string | null;
  url: string;
  dueDate?: string | null;
  priority?: number | null;
  updatedAt: string;
  createdAt: string;
  state?: { id: string; name: string; type: string } | null;
  assignee?: LinearUserRef | null;
  creator?: LinearUserRef | null;
  project?: { name: string } | null;
  parent?: { identifier?: string } | null;
  labels?: { nodes?: { name: string }[] } | null;
}

/** Same-tick comment batching: every issue node's `comments()` closure
 * funnels here; one flush answers the whole sweep. */
class CommentBatcher {
  private waiting = new Map<
    string,
    ((conn: LinearConnectionLike<LinearCommentNode>) => void)[]
  >();
  private scheduled = false;

  constructor(private raw: RawRequest) {}

  request(issueId: string): Promise<LinearConnectionLike<LinearCommentNode>> {
    return new Promise((resolve) => {
      const q = this.waiting.get(issueId);
      if (q) q.push(resolve);
      else this.waiting.set(issueId, [resolve]);
      if (!this.scheduled) {
        this.scheduled = true;
        setTimeout(() => void this.flush(), 10);
      }
    });
  }

  private async flush(): Promise<void> {
    const batch = this.waiting;
    this.waiting = new Map();
    this.scheduled = false;
    const ids = [...batch.keys()];
    const byIssue = new Map<string, LinearCommentNode[]>();
    // chunks, not one query capped at 100: every swept issue asks now, and a
    // sweep can carry more than 100 (triage + assigned + inbox)
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += COMMENT_CHUNK) chunks.push(ids.slice(i, i + COMMENT_CHUNK));
    await Promise.all(
      chunks.map(async (chunk) => {
        try {
          const res = await this.raw(COMMENTS_QUERY, { ids: chunk, first: chunk.length });
          const nodes =
            ((res.data as { issues?: { nodes?: { id: string; comments?: { nodes?: LinearCommentNode[] } }[] } })
              ?.issues?.nodes) ?? [];
          for (const n of nodes) byIssue.set(n.id, n.comments?.nodes ?? []);
        } catch {
          /* comments are enrichment, not truth: this chunk resolves empty */
        }
      }),
    );
    for (const [id, resolvers] of batch) {
      const conn = { nodes: byIssue.get(id) ?? [] };
      for (const r of resolvers) r(conn);
    }
  }
}

function toNode(rawIssue: RawIssue, batcher: CommentBatcher): LinearIssueNode {
  return {
    ...rawIssue,
    description: rawIssue.description ?? undefined,
    state: rawIssue.state ?? undefined,
    assignee: rawIssue.assignee ?? undefined,
    creator: rawIssue.creator ?? undefined,
    project: rawIssue.project ?? undefined,
    parentIdentifier: rawIssue.parent?.identifier ?? null,
    labelNames: (rawIssue.labels?.nodes ?? []).map((l) => l.name),
    comments: () => batcher.request(rawIssue.id),
  } as LinearIssueNode;
}

/** Linear's edge answers a sweep query with a 502/503 ("upstream connect
 * error or disconnect/reset before headers") every so often. One such answer
 * must not fail the whole sweep and show a credential error on the Connections
 * page. Retry ONCE after a short pause, only for transient failures; a 401 or a malformed query goes
 * straight back to the caller. */
export const TRANSIENT_RETRY_DELAY_MS = 1500;
export function withTransientRetry(inner: RawRequest, delayMs = TRANSIENT_RETRY_DELAY_MS): RawRequest {
  return async (query, variables) => {
    try {
      return await inner(query, variables);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (classifySyncError(msg) !== "transient") throw e;
      await new Promise((r) => setTimeout(r, delayMs));
      return inner(query, variables);
    }
  };
}

/* Archive / unarchive / snooze go through raw GraphQL: the SDK method names
 * for these drift across versions (updateNotification vs
 * notificationUpdate), and a renamed method silently disables the write. The
 * mutation names below are the ones in Linear's GraphQL schema. */
const NOTIF_ARCHIVE = `mutation ($id: String!) { notificationArchive(id: $id) { success } }`;
const NOTIF_UNARCHIVE = `mutation ($id: String!) { notificationUnarchive(id: $id) { success } }`;
const NOTIF_UPDATE = `mutation ($id: String!, $input: NotificationUpdateInput!) { notificationUpdate(id: $id, input: $input) { success } }`;

type Raw = (q: string, v: Record<string, unknown>) => Promise<{ data?: unknown }>;

export function notificationWrites(raw: Raw) {
  const ok = (res: { data?: unknown }, key: string) => ({
    success: !!(res.data as Record<string, { success?: boolean } | undefined> | undefined)?.[key]?.success,
  });
  return {
    notificationUpdate: async (id: string, input: { readAt?: string; snoozedUntilAt?: string | null }) =>
      ok(await raw(NOTIF_UPDATE, { id, input }), "notificationUpdate"),
    notificationArchive: async (id: string) => ok(await raw(NOTIF_ARCHIVE, { id }), "notificationArchive"),
    notificationUnarchive: async (id: string) => ok(await raw(NOTIF_UNARCHIVE, { id }), "notificationUnarchive"),
  };
}

/** One authenticated raw GraphQL call with the sweep's retry policy, for
 * modules that speak GraphQL directly (triage grooming). */
export function createLinearRaw(ctx: AdapterContext): RawRequest {
  const { apiKey, accessToken } = ctx.credentials;
  if (!apiKey && !accessToken) {
    throw new Error("linear adapter: credentials.apiKey or credentials.accessToken is required");
  }
  const sdk = apiKey
    ? new LinearClient({ apiKey, signal: sweepBudgetSignal() })
    : new LinearClient({ accessToken, signal: sweepBudgetSignal() });
  return withTransientRetry(async (query, variables) => {
    const res = await sdk.client.rawRequest(query, variables);
    return { data: res.data };
  });
}

/** Build the LinearClientLike the sweep consumes: reads via 3 flat raw
 * queries (+1 batched comments query), writes via the SDK. */
export function createResolvedLinearClient(
  ctx: AdapterContext,
  rawOverride?: RawRequest,
): LinearClientLike {
  const { apiKey, accessToken } = ctx.credentials;
  if (!apiKey && !accessToken) {
    throw new Error("linear adapter: credentials.apiKey or credentials.accessToken is required");
  }
  const sdk = apiKey
    ? new LinearClient({ apiKey, signal: sweepBudgetSignal() })
    : new LinearClient({ accessToken, signal: sweepBudgetSignal() });
  const once: RawRequest =
    rawOverride ??
    (async (query, variables) => {
      const res = await sdk.client.rawRequest(query, variables);
      return { data: res.data };
    });
  const raw = withTransientRetry(once);
  const batcher = new CommentBatcher(raw);

  return {
    async notifications(
      variables?: LinearNotificationsVariables,
    ): Promise<LinearConnectionLike<LinearNotificationNode>> {
      const res = await raw(NOTIFICATIONS_QUERY, {
        first: variables?.first ?? 50,
        after: variables?.after ?? null,
        filter: variables?.filter ?? null,
      });
      const conn = (res.data as {
        notifications?: {
          pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
          nodes?: (Omit<LinearNotificationNode, "issue" | "actor" | "comment"> & {
            comment?: { body?: string | null } | null;
            issue?: RawIssue | null;
            actor?: LinearUserRef | null;
          })[];
        };
      })?.notifications;
      return {
        nodes: (conn?.nodes ?? []).map((n) => ({
          ...n,
          issueId: n.issue?.id ?? null,
          issue: n.issue ? toNode(n.issue, batcher) : undefined,
          actor: n.actor ?? undefined,
        })),
        pageInfo: conn?.pageInfo ?? {},
      };
    },

    async issues(
      variables?: LinearIssuesVariables,
    ): Promise<LinearConnectionLike<LinearIssueNode>> {
      const res = await raw(ISSUES_QUERY, {
        first: variables?.first ?? 50,
        filter: variables?.filter ?? {},
      });
      const nodes =
        ((res.data as { issues?: { nodes?: RawIssue[] } })?.issues?.nodes) ?? [];
      return { nodes: nodes.map((n) => toNode(n, batcher)) };
    },

    // single-issue + write paths keep the SDK (few requests, full types)
    issue: (id) => sdk.issue(id),
    teams: (v) => sdk.teams(v),
    users: (v) => sdk.users(v as Parameters<typeof sdk.users>[0]),
    projects: (v) => sdk.projects(v as Parameters<typeof sdk.projects>[0]),
    workflowState: (id) => sdk.workflowState(id),
    updateIssue: (id, input) => sdk.updateIssue(id, input),
    createComment: (input) => sdk.createComment(input),
    createIssue: (input) => sdk.createIssue(input as Parameters<typeof sdk.createIssue>[0]),
    // read / snooze / archive / unarchive, all by mutation name
    ...notificationWrites(once),
  } as LinearClientLike;
}
