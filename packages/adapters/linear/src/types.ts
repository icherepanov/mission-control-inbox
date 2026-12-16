/* Minimal structural subset of the @linear/sdk LinearClient used by this
 * adapter. The real LinearClient satisfies this interface; contract tests
 * inject a fake that returns plain fixture objects. Relation fields are
 * typed MaybeLazy because the real SDK returns lazy promises for relations
 * while fixtures carry resolved plain objects — mapping code awaits both. */

/** value or promise of value; `await` normalizes both. Recorded payloads
 * carry `null` where the SDK getters return `undefined`, so both appear. */
export type MaybeLazy<T> = T | null | Promise<T | null | undefined>;

export interface LinearUserRef {
  id?: string;
  name?: string;
  displayName?: string;
  email?: string;
  /** profile URL ("https://linear.app/ws/profiles/key"), present on the
   * workspace-users query; embedding it bare in a comment body creates a
   * real notifying @mention */
  url?: string;
  active?: boolean;
}

export interface LinearStateRef {
  /** workflow state name, e.g. "Triage", "In Progress" */
  name: string;
  /** workflow state type: triage|backlog|unstarted|started|completed|canceled|duplicate */
  type: string;
}

export interface LinearProjectRef {
  name: string;
}

export interface LinearProjectNode {
  id: string;
  name: string;
  description?: string | null;
  /** planned | started | paused | completed | canceled */
  state?: string | null;
}

export interface LinearCommentNode {
  id?: string;
  /** markdown body */
  body: string;
  createdAt: Date | string;
  user?: MaybeLazy<LinearUserRef | undefined>;
}

export interface LinearAttachmentNode {
  title: string;
  url: string;
}

export interface LinearConnectionLike<N> {
  nodes: N[];
  /** present on paginated reads; absent in fixtures (treated as complete) */
  pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
}

export interface LinearIssueNode {
  id: string;
  /** human readable identifier, e.g. "GRO-123" */
  identifier: string;
  title: string;
  /** markdown */
  description?: string | null;
  url: string;
  createdAt: Date | string;
  updatedAt: Date | string;
  /** "YYYY-MM-DD" timeless date */
  dueDate?: string | null;
  /** Linear numeric: 0 none, 1 urgent, 2 high, 3 normal, 4 low */
  priority?: number | null;
  state?: MaybeLazy<LinearStateRef | undefined>;
  assignee?: MaybeLazy<LinearUserRef | undefined>;
  creator?: MaybeLazy<LinearUserRef | undefined>;
  project?: MaybeLazy<LinearProjectRef | undefined>;
  /** team relation, used to resolve the Canceled state when canceling */
  team?: MaybeLazy<LinearTeamNode | undefined>;
  /** pre-resolved by the raw read client (the SDK path leaves them absent) */
  parentIdentifier?: string | null;
  labelNames?: string[];
  comments?(variables?: {
    first?: number;
    last?: number;
  }): Promise<LinearConnectionLike<LinearCommentNode>>;
  attachments?(variables?: {
    first?: number;
  }): Promise<LinearConnectionLike<LinearAttachmentNode>>;
}

/** Union supertype of the SDK's notification classes. Linear has 13 concrete
 * types (IssueNotification, PullRequestNotification, ProjectNotification,
 * DocumentNotification, …); only issue-bearing ones carry issueId/issue, so the
 * interface-level title/subtitle/url are what make the rest representable. */
export interface LinearNotificationNode {
  id: string;
  /** e.g. issueAssignedToYou, issueNewComment, issueStatusChanged, issueDue */
  type: string;
  createdAt: Date | string;
  readAt?: Date | string | null;
  issueId?: string | null;
  issue?: MaybeLazy<LinearIssueNode | undefined>;
  actor?: MaybeLazy<LinearUserRef | undefined>;
  /** Notification-interface fields, present on every concrete type */
  title?: string | null;
  subtitle?: string | null;
  url?: string | null;
  /** Linear itself is the actor (product announcements, welcome, usage alerts) */
  isLinearActor?: boolean | null;
  /** snoozed in Linear's inbox: the owner already parked it there */
  snoozedUntilAt?: Date | string | null;
  /** the comment behind a comment notification (IssueNotification only) */
  comment?: MaybeLazy<{ body?: string | null } | undefined>;
}

export interface LinearIssuesVariables {
  first?: number;
  includeArchived?: boolean;
  /** GraphQL IssueFilter; typed loosely so the fake client stays simple */
  filter?: Record<string, unknown>;
}

export interface LinearNotificationsVariables {
  first?: number;
  /** pagination cursor (endCursor of the previous page) */
  after?: string | null;
  /** GraphQL NotificationFilter; note it has NO read/unread field, so the
   * sweep filters unread client-side and paginates to cover them all */
  filter?: Record<string, unknown>;
}

/* ---- triage write-back shapes ---- */

export interface LinearWorkflowStateNode {
  id: string;
  name: string;
  /** triage|backlog|unstarted|started|completed|canceled */
  type: string;
}

export interface LinearCycleNode {
  id: string;
  number?: number;
  name?: string | null;
  startsAt?: Date | string | null;
  endsAt?: Date | string | null;
}

export interface LinearTeamNode {
  id: string;
  name: string;
  key?: string;
  states?(variables?: {
    first?: number;
  }): Promise<LinearConnectionLike<LinearWorkflowStateNode>>;
  members?(variables?: {
    first?: number;
  }): Promise<LinearConnectionLike<LinearUserRef>>;
  cycles?(variables?: {
    first?: number;
  }): Promise<LinearConnectionLike<LinearCycleNode>>;
  /** projects this team may file issues under. A project belongs to one or
   * more teams, and filing an issue under one its team cannot see is the
   * "Discrepancy between issue team and state, cycle or project" rejection. */
  projects?(variables?: {
    first?: number;
  }): Promise<LinearConnectionLike<LinearProjectNode>>;
}

export interface LinearTeamsVariables {
  first?: number;
  filter?: Record<string, unknown>;
}

export interface LinearUpdatePayload {
  success?: boolean;
  issue?: MaybeLazy<LinearIssueNode | undefined>;
}

/** The subset of LinearClient this adapter calls. */
export interface LinearClientLike {
  notifications(
    variables?: LinearNotificationsVariables,
  ): Promise<LinearConnectionLike<LinearNotificationNode>>;
  issues(
    variables?: LinearIssuesVariables,
  ): Promise<LinearConnectionLike<LinearIssueNode>>;
  issue(id: string): Promise<LinearIssueNode>;
  /* write-back (optional so the read-only fake in tests need not implement) */
  teams?(
    variables?: LinearTeamsVariables,
  ): Promise<LinearConnectionLike<LinearTeamNode>>;
  /** workspace users: the team directory for tagging & forwarding */
  users?(variables?: {
    first?: number;
    after?: string | null;
    filter?: Record<string, unknown>;
  }): Promise<LinearConnectionLike<LinearUserRef>>;
  /** workspace projects: routing by meaning needs more than the name */
  projects?(variables?: {
    first?: number;
    filter?: Record<string, unknown>;
  }): Promise<LinearConnectionLike<LinearProjectNode>>;
  workflowState?(id: string): Promise<LinearWorkflowStateNode | undefined>;
  updateIssue?(
    id: string,
    input: Record<string, unknown>,
  ): Promise<LinearUpdatePayload>;
  createComment?(input: {
    issueId: string;
    body: string;
  }): Promise<{ success?: boolean; comment?: MaybeLazy<{ id?: string; url?: string } | undefined> }>;
  /** create a new issue, only after the owner approved its text */
  createIssue?(input: Record<string, unknown>): Promise<LinearUpdatePayload>;
  /** mark a notification read, or snooze it (snoozedUntilAt; null unsnoozes) */
  notificationUpdate?(
    id: string,
    input: { readAt?: string; snoozedUntilAt?: string | null },
  ): Promise<{ success?: boolean }>;
  /** archive = Linear's own "Done" in the inbox: the item leaves the inbox
   * list entirely (read-but-present notifications stay in it) */
  notificationArchive?(id: string): Promise<{ success?: boolean }>;
  /** put an archived notification back in the inbox (undo) */
  notificationUnarchive?(id: string): Promise<{ success?: boolean }>;
}
