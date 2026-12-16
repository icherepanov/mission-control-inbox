import type { Digest } from "@mission-control/core";
import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/* ============================================================
 * DB tables. Postgres + Drizzle. The `events` table is
 * the spine: append-only, replayable.
 * ============================================================ */

export const users = pgTable("users", {
  id: text("id").primaryKey(), // the person's email
  email: text("email").notNull().unique(),
  name: text("name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Per-person profile + preferences (multi-user). userId = email. The
 * instance config provides org-level defaults; this row carries who the
 * person is (identity for the adapters + prompts) and their prefs. */
export const userProfiles = pgTable("user_profiles", {
  userId: text("user_id").primaryKey(),
  name: text("name").notNull(),
  firstName: text("first_name").notNull(),
  role: text("role").notNull().default(""),
  slackUserId: text("slack_user_id"),
  linearUserEmail: text("linear_user_email"),
  /** person-level scoring prefs: vips, autoSenders, autoSubjects … */
  prefs: jsonb("prefs").$type<Record<string, unknown>>().notNull().default({}),
  onboardedAt: timestamp("onboarded_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const connections = pgTable(
  "connections",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    source: text("source").notNull(), // gmail | slack | linear
    /** OAuth tokens, encrypted at rest (AES-256-GCM, key in env; see crypto.ts) */
    tokens: text("tokens").notNull(),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("connections_user_source").on(t.userId, t.source)],
);

export const items = pgTable(
  "items",
  {
    id: text("id").notNull(), // "<source>:<stable-external-id>"
    userId: text("user_id").notNull(),
    source: text("source").notNull(),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    fromName: text("from_name").notNull(),
    fromEmail: text("from_email"),
    fromExternalId: text("from_external_id"),
    participants: jsonb("participants").$type<string[]>(),
    ts: timestamp("ts", { withTimezone: true }).notNull(),
    firstTs: timestamp("first_ts", { withTimezone: true }),
    body: jsonb("body")
      .$type<{
        snippet: string;
        transcript?: unknown[];
        thread?: unknown[];
        full?: string;
        fullRef?: string;
      }>()
      .notNull(),
    urls: jsonb("urls")
      .$type<{ canonical: string; related: string[] }>()
      .notNull(),
    sourceMeta: jsonb("source_meta").$type<Record<string, unknown>>().notNull().default({}),
    contentHash: text("content_hash").notNull(),
    /** enrichment result; digestHash tracks which contentHash it was computed for */
    /* the core type itself: a hand-kept subset here would drift from it.
     * $type is compile-time only. */
    digest: jsonb("digest").$type<Digest>(),
    digestHash: text("digest_hash"),
    /** denormalized triage state (events remain the audit trail) */
    state: text("state").notNull().default("open"), // open | done
    snoozedUntil: timestamp("snoozed_until", { withTimezone: true }),
    doneAt: timestamp("done_at", { withTimezone: true }),
    resolvedExternally: boolean("resolved_externally").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // two users can legitimately hold the same external item (same Linear
    // issue, same Slack thread) — the row is scoped per person
    primaryKey({ columns: [t.userId, t.id] }),
    index("items_user_ts").on(t.userId, t.ts),
    // pending-enrichment + external-read reconcile filter on (user, state)
    index("items_user_state").on(t.userId, t.state),
  ],
);

export const events = pgTable(
  "events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    v: integer("v").notNull().default(1),
    type: text("type").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("events_type_id").on(t.type, t.id)],
);

export const decisions = pgTable(
  "decisions",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    itemId: text("item_id").notNull(),
    action: text("action").notNull(), // done|wait|irrelevant|open|draft_approved|draft_edited|external|undo
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("decisions_item").on(t.itemId),
    // the nightly learning pass scans a user's recent decisions
    index("decisions_user_created").on(t.userId, t.createdAt),
  ],
);

export const rules = pgTable("rules", {
  id: serial("id").primaryKey(),
  /** null = legacy org-global row (pre-multi-user) */
  userId: text("user_id"),
  version: integer("version").notNull(),
  status: text("status").notNull(), // active | proposed | rejected | superseded
  ruleset: jsonb("ruleset").$type<Record<string, unknown>>().notNull(),
  evidence: jsonb("evidence").$type<Record<string, unknown>>(),
  approvedBy: text("approved_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const mutes = pgTable(
  "mutes",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    muteKey: text("mute_key").notNull(), // "source|sender"
    count: integer("count").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("mutes_user_key").on(t.userId, t.muteKey)],
);

export const drafts = pgTable("drafts", {
  id: serial("id").primaryKey(),
  userId: text("user_id"),
  itemId: text("item_id").notNull(),
  kind: text("kind").notNull(),
  content: text("content").notNull(),
  edited: boolean("edited").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const actions = pgTable("actions", {
  id: serial("id").primaryKey(),
  itemId: text("item_id").notNull(),
  adapterId: text("adapter_id").notNull(),
  kind: text("kind").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  approvalState: text("approval_state").notNull().default("pending"),
  externalRef: text("external_ref"),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  executedAt: timestamp("executed_at", { withTimezone: true }),
});

export const auditLog = pgTable(
  "audit_log",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    actionId: integer("action_id"),
    what: text("what").notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // the feed counts this week's auto-clears from here on every load
  (t) => [index("audit_log_user_created").on(t.userId, t.createdAt)],
);

export const pushSubscriptions = pgTable("push_subscriptions", {
  id: serial("id").primaryKey(),
  userId: text("user_id").notNull(),
  subscription: jsonb("subscription").$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const cursors = pgTable(
  "cursors",
  {
    userId: text("user_id").notNull(),
    adapterId: text("adapter_id").notNull(),
    cursor: text("cursor"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.adapterId] })],
);

/** First-party usage analytics: no third-party trackers.
 * event = a short name (e.g. "card.done", "voice.approved"); props holds
 * non-sensitive dimensions only — NEVER message bodies. */
export const usageEvents = pgTable(
  "usage_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    event: text("event").notNull(),
    props: jsonb("props").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("usage_events_user_created").on(t.userId, t.createdAt)],
);

/** Small app-level settings (AI provider/model routing, UI prefs).
 * One row per key; value is arbitrary JSON. */
export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Facts the briefs read: corrections and preferences (see learning.ts) */
export const facts = pgTable(
  "facts",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    scope: text("scope").notNull(), // person | deal | preference | style
    subject: text("subject").notNull(),
    text: text("text").notNull(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("facts_user_scope").on(t.userId, t.scope, t.subject)],
);

/* ============================================================
 * Tenancy. A workspace is a company; a membership is a person in
 * it with a role; an invitation is how someone outside the claimed
 * domain gets in. Memberships are ensured on sign-in, and the
 * instance's own domain becomes the first workspace. Data tables
 * are keyed by user_id (an email), not by workspace_id.
 * ============================================================ */

export const workspaces = pgTable(
  "workspaces",
  {
    id: text("id").primaryKey(), // short random slug-safe id
    name: text("name").notNull(),
    /** email domain whose addresses may join by signing in (null = invite only) */
    domain: text("domain"),
    /** plan key: free | team | business — entitlements resolve from it */
    plan: text("plan").notNull().default("free"),
    /** workspace-level defaults: VIPs, team, auto-clear policy, AI routing */
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("workspaces_domain").on(t.domain)],
);

export const memberships = pgTable(
  "memberships",
  {
    workspaceId: text("workspace_id").notNull(),
    userId: text("user_id").notNull(), // email, lower-case, same key as every data table
    role: text("role").notNull().default("member"), // admin | member
    invitedBy: text("invited_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.userId] }),
    // "which workspace is this person in" is the question every request asks
    index("memberships_user").on(t.userId),
  ],
);

export const invitations = pgTable(
  "invitations",
  {
    id: serial("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    email: text("email").notNull(), // lower-case
    role: text("role").notNull().default("member"),
    /** random, unguessable; the invite link carries it */
    token: text("token").notNull(),
    invitedBy: text("invited_by").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("invitations_token").on(t.token),
    index("invitations_email").on(t.email),
  ],
);

/* The assistant's learning record: one row per review of a proposal. What it
 * proposed (rule + action), what the owner did with it (accept / edit /
 * reject), the reason they gave, and what they chose instead. Agreement per
 * rule is read from here and from nowhere else. A row with verdict "auto" is
 * not a human answer and never counts as agreement. */
export const proposalReviews = pgTable(
  "proposal_reviews",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    itemId: text("item_id").notNull(),
    source: text("source").notNull(),
    rule: text("rule").notNull(),
    proposed: jsonb("proposed").$type<Record<string, unknown>>().notNull(),
    verdict: text("verdict").notNull(),
    reason: text("reason"),
    final: jsonb("final").$type<Record<string, unknown>>(),
    /** what the card looked like at the decision: band, digest u/type, kind */
    features: jsonb("features").$type<Record<string, unknown>>().notNull().default({}),
    /** ms between the card showing and the decision, when known */
    dwellMs: integer("dwell_ms"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("proposal_reviews_user_rule").on(t.userId, t.rule, t.id)],
);
