import { z } from "zod";

/* ============================================================
 * Canonical data model. All I/O across ports is
 * zod-validated at the boundary.
 * ============================================================ */

export const MsgFileSchema = z.object({
  name: z.string(),
  /** human link — a Slack permalink that opens the file in Slack */
  url: z.string(),
  /** auth-gated origin URL (url_private) — served through the app's proxy */
  privateUrl: z.string().optional(),
  /** Slack's own rendered preview (always PNG/JPEG, even for a HEIC upload,
   * which no browser can decode) — this is what a card shows inline. For a
   * video it is the poster frame. */
  thumbUrl: z.string().optional(),
  /** a playable video: Slack's transcoded mp4 when it made one, else the upload
   * itself. Auth-gated like privateUrl, so it plays through the app's proxy —
   * the card shows the clip instead of a link to go watch it elsewhere. */
  videoUrl: z.string().optional(),
  mimetype: z.string().optional(),
  size: z.number().optional(),
});
export type MsgFile = z.infer<typeof MsgFileSchema>;

export const MsgSchema = z.object({
  from: z.string(),
  me: z.boolean().optional(),
  ts: z.number(), // epoch ms
  text: z.string(),
  /** image URLs the text's "[img]" placeholders stand for (Linear comments) */
  images: z.array(z.string()).optional(),
  /** files shared WITH this message (Slack uploads) — the card must show
   * them: "see attached" with an invisible PDF is no context at all */
  files: z.array(MsgFileSchema).optional(),
});
export type Msg = z.infer<typeof MsgSchema>;

export const SourceSchema = z.enum(["gmail", "slack", "linear"]);
export type Source = z.infer<typeof SourceSchema>;

export const CanonicalItemSchema = z.object({
  /** "<source>:<stable-external-id>" */
  id: z.string(),
  userId: z.string(),
  source: SourceSchema,
  /** thread | conversation | mention | dm | channel | issue_mine | issue_triage */
  kind: z.string(),
  title: z.string(),
  from: z.object({
    name: z.string(),
    email: z.string().optional(),
    externalId: z.string().optional(),
  }),
  participants: z.array(z.string()).optional(),
  /** last activity by someone other than the owner (epoch ms) */
  ts: z.number(),
  /** conversation start (epoch ms) */
  firstTs: z.number().optional(),
  body: z.object({
    snippet: z.string(),
    transcript: z.array(MsgSchema).optional(),
    thread: z.array(MsgSchema).optional(),
    /** full markdown/plaintext content when available (linear description, full email) */
    full: z.string().optional(),
    fullRef: z.string().optional(),
  }),
  urls: z.object({
    canonical: z.string(),
    related: z.array(z.string()).default([]),
  }),
  /** status, dueDate, priority, channel, labels ... */
  sourceMeta: z.record(z.string(), z.unknown()).default({}),
  /** drives re-enrichment */
  contentHash: z.string(),
});
export type CanonicalItem = z.infer<typeof CanonicalItemSchema>;

/**
 * What the Linear adapter actually writes into sourceMeta — the ONE shape
 * shared by the writer (buildItem) and every reader, so nobody re-invents
 * these key names through ad-hoc casts. sourceMeta itself stays a free record in the schema (other sources
 * store other keys); this is the reader's contract for linear items.
 */
export interface LinearMeta {
  /** human identifier, e.g. "GRO-123" */
  key?: string;
  status?: string;
  /** triage|backlog|unstarted|started|completed|canceled */
  statusType?: string;
  dueDate?: string | null;
  priority?: number;
  project?: string;
  assignee?: string;
  team?: string;
  cycle?: string;
  /** epoch ms of issue creation */
  created?: number;
  /** parent issue identifier, when this is a sub-issue */
  parent?: string;
  labels?: string[];
  /** who filed it */
  creator?: string;
  notificationTypes?: string[];
  notificationReason?: string;
  /** mention|assign|due|comment|watch */
  notifWeight?: string;
  notificationIds?: string[];
}

/** Typed view over a linear item's sourceMeta (works on CanonicalItem and the
 * web app's FeedCard alike). A view, not a parse: absent keys stay absent. */
export function linearMeta(x: { sourceMeta?: Record<string, unknown> }): LinearMeta {
  return (x.sourceMeta ?? {}) as LinearMeta;
}

export const DigestActionSchema = z.enum([
  "reply",
  "create_task",
  "review",
  "decide",
  "approve",
  "read",
]);
export type DigestAction = z.infer<typeof DigestActionSchema>;

/** The version of the brief rules. Raise it when the rules change: every open
 * card with an older brief is then briefed once more. */
export const DIGEST_V = 5;

export const DigestSchema = z.object({
  /** what's going on — one sentence, names + concrete point */
  gist: z.string(),
  /** the decision/action the owner must take, or null if pure FYI */
  ask: z.string().nullable(),
  /** the brief: the substance of the item, so no digging is needed. This is
   * the card (the raw description is collapsed), so it carries the concrete
   * detail and cites Linear ticket identifiers by name. "" when the gist
   * already says everything. */
  context: z.string().default(""),
  action: DigestActionSchema,
  u: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
  /** the whole item as ONE finished thought that fits a single line (<= 90
   * chars): what the owner must do and about what, or the result. Absent on
   * older briefs: see digestLine(). */
  line: z.string().optional(),
  /** what KIND of thing this is for the owner — the Glance filter. Absent on
   * older briefs — see digestType(). */
  type: z.enum(["decision", "reply", "task", "knowledge", "notification"]).optional(),
  /** the 0-4 concrete facts that change what the owner decides or does next
   * (numbers, deadlines, who waits on whom, what is already decided, the
   * options). The card shows these under the line instead of the prose
   * context. Absent on older briefs. */
  facts: z.array(z.string()).optional(),
  /** which brief rules wrote it (DIGEST_V): a Linear task briefed under
   * older rules is briefed again once */
  v: z.number().int().optional(),
});
export type Digest = z.infer<typeof DigestSchema>;
export type DigestType = NonNullable<Digest["type"]>;
export const DIGEST_TYPES: readonly DigestType[] = ["decision", "reply", "task", "knowledge", "notification"];

/** The type a brief carries, or the best reading of an older brief that has
 * none: its action and ask already say most of it. */
export function digestType(
  d: Pick<Digest, "type" | "action" | "ask" | "u" | "context"> | null | undefined,
  hint: { source?: string; kind?: string } = {},
): DigestType {
  // something asked of the owner is never "just a notification", even when the
  // model files it there (a sign-in alert that asks to secure the account)
  if (d?.type && d.ask && (d.type === "notification" || d.type === "knowledge")) return "task";
  if (d?.type) return d.type;
  if (!d) return hint.kind === "dm" || hint.kind === "mention" || hint.kind === "thread" ? "reply" : "notification";
  if (d.action === "decide" || d.action === "approve") return "decision";
  if (d.action === "reply") return "reply";
  if (d.action === "create_task" || d.action === "review" || d.ask) return "task";
  // a brief with real substance behind it is worth knowing; a bare event is not
  return d.context && d.context.trim().length > 80 ? "knowledge" : "notification";
}

/* ============================================================
 * Decisions & actions
 * ============================================================ */

export const SelfActivitySchema = z.object({
  itemId: z.string(),
  evidence: z.string(),
  ts: z.number(),
});
export type SelfActivity = z.infer<typeof SelfActivitySchema>;

/* ============================================================
 * Policy
 * ============================================================ */

export const BandSchema = z.enum(["P0", "P1", "P2", "AUTO"]);
export type Band = z.infer<typeof BandSchema>;

export const ScoredSchema = z.object({
  band: BandSchema,
  score: z.number(),
  why: z.array(z.string()),
});
export type Scored = z.infer<typeof ScoredSchema>;

export const RuleSetSchema = z.object({
  version: z.number().default(1),
  vips: z.array(z.string()),
  team: z.array(z.string()),
  bizdevKeywords: z.array(z.string()),
  autoSenders: z.array(z.string()),
  autoSubjects: z.array(z.string()),
  securityKeywords: z.array(z.string()),
  freshHours: z.number().default(24),
  snoozeHour: z.number().default(9),
  /* ---- the personal layer (applyUserPrefs fills these; a stored rules row
   * never carries them, and the owner's lists never touch them). What one
   * teammate is driving this quarter is not an org rule. ---- */
  /** topics and projects THIS person is driving — a boost, never a filter */
  focusKeywords: z.array(z.string()).default([]),
  /** Slack channels this person actually works in */
  focusChannels: z.array(z.string()).default([]),
  /** topics this person said can wait: lowers the score, can never hide an item */
  deferKeywords: z.array(z.string()).default([]),
  /** muteKey ("source|sender") -> count of "not relevant" marks; >=2 mutes */
  mutes: z.record(z.string(), z.number()).default({}),
  /** automation ladder: "<actionKind>:<counterpartyClass>" -> 1..4 */
  ladder: z.record(z.string(), z.number()).default({}),
});
export type RuleSet = z.infer<typeof RuleSetSchema>;

/* ============================================================
 * Memory
 * ============================================================ */

export const FactSchema = z.object({
  id: z.string().optional(),
  scope: z.enum(["person", "deal", "preference", "style"]),
  subject: z.string(),
  text: z.string(),
  ts: z.number(),
});
export type Fact = z.infer<typeof FactSchema>;

export interface MemorySnapshot {
  facts: Fact[];
  styleProfile?: string;
  /** what the owner said the assistant got wrong, in the owner's words,
   * newest first; every brief applies them */
  corrections?: string[];
}

/* ============================================================
 * Ports. The ENABLED set of implementations is wired in
 * apps/web/lib/services.ts (buildSources); swapping = new impl +
 * one branch there.
 * ============================================================ */

export interface PollResult {
  items: CanonicalItem[];
  cursor: string;
  /** notifications the adapter marked read in the source during this poll
   * (e.g. Linear inbox noise auto-dismissed) — for reporting/audit */
  dismissed?: number;
  /** external-read reconciliation: for the listed item kinds this poll
   * enumerated the COMPLETE set of still-pending items; any open item of
   * those kinds absent from presentIds was handled in the source (read/
   * routed/closed there) and should auto-resolve. Adapters omit this when
   * the enumeration was incomplete (pagination caps) to avoid false
   * resolves. */
  reconcile?: {
    kinds: string[];
    presentIds: string[];
    /** epoch ms: only items at or after this are covered by the enumeration.
     * An adapter that can only see a bounded window (the Linear inbox walk
     * reaches 30 days back) sets this so an older card is never auto-resolved
     * merely for being out of scan range. */
    notBefore?: number;
  };
  /** per-conversation read marks (Slack): the owner has read everything up
   * to lastReadTs in this channel — open items at or before it resolve. */
  readMarks?: { channel: string; lastReadTs: number }[];
  /** Non-fatal conditions that degrade a feature of this source (a token
   * missing a scope, a cursor the API refused). The sweep still succeeded,
   * so these are not `error`s — but they are persisted per source and shown
   * where the credential is edited, because nobody reads a log line. Human
   * sentences, first one wins. */
  warnings?: string[];
  /** Notifications this poll marked read in the source on its own (named
   * noise). One entry per write, with the rule that fired, so the pipeline
   * can put every external read-mark in the audit log. Only ever non-empty
   * when the user opted into auto-clearing (AdapterContext.autoClear). */
  cleared?: { id: string; rule: string; ref?: string }[];
  /** source-inbox accounting for the either/or invariant: every unread
   * notification must end up either surfaced as a card or cleaned in the
   * source. `stranded` is the count that ended up as neither and must be 0. */
  inbox?: {
    unread: number;
    surfaced: number;
    cleaned: number;
    snoozed: number;
    stranded: number;
    managed?: boolean;
    /** tickets in the triage lane (Linear) */
    triage?: number;
  };
  /** the unread source notifications this sweep turned into cards, with when
   * each was created — so the pipeline can clear the ones whose card is
   * already closed (see SourceAdapter.drainInbox). Only when the person lets
   * the app manage that inbox. */
  inboxUnread?: { id: string; createdAt: number }[];
}

/** Passed to every adapter factory. Credentials carry whatever that
 * adapter needs (gmail: clientId/clientSecret/refreshToken; slack:
 * userToken; linear: apiKey or accessToken). */
export interface AdapterContext {
  userId: string;
  /** instance config subset adapters need; typed loosely to avoid a config dependency cycle */
  config: {
    owner: {
      email: string;
      name: string;
      firstName: string;
      slackUserId?: string;
      linearUserEmail?: string;
    };
    linear: { triageTeam: string; triageStatus: string; lookbackDays: number };
    slack: { lookbackDays: number };
    freshHours: number;
  };
  credentials: Record<string, string | undefined>;
  /** Which source inboxes this person lets the app write read-marks into.
   * ABSENT MEANS NONE: an adapter given no flag marks nothing read, neither
   * the notifications it turns into cards nor the noise it recognises — it
   * surfaces everything instead. The app resolves the flag per user (off for
   * everyone until they turn it on; see core/policy/prefs). */
  autoClear?: Partial<Record<"linear" | "gmail" | "slack", boolean>>;
}

/** Type guard shared by the adapters: distinguishes a live AdapterContext
 * from an injected fake client in the (clientOrCtx) call pattern. */
export function isAdapterContext(v: unknown): v is AdapterContext {
  return (
    typeof v === "object" && v !== null && "credentials" in v && "config" in v && "userId" in v
  );
}

export interface SourceAdapter {
  id: "gmail" | "slack" | "linear" | string;
  /** initial + catch-up sync */
  backfill(since: Date): AsyncIterable<CanonicalItem>;
  poll(cursor: string | null): Promise<PollResult>;
  /** preferred when available */
  webhook?(req: Request): Promise<CanonicalItem[]>;
  /** powers auto-resolve */
  detectSelfActivity(event: unknown): SelfActivity | null;
  /** UNIVERSAL inbound read-sync. Every sweep the pipeline hands the adapter
   * this user's OPEN cards for the source (past the ingest guard) and asks
   * which of them the person has already handled AT THE SOURCE — read the
   * conversation, read or archived the notification, closed the thread. The
   * pipeline resolves those and audits each with the evidence. This is the
   * one place the rule "handled there = gone here" lives, for every source
   * alike; a poll's own `reconcile`/`readMarks` only cover what that sweep
   * happened to touch. Best-effort: skip what cannot be checked, never throw
   * for one bad id, never guess — an empty answer is always safe. */
  checkHandled?(open: OpenCardRef[]): Promise<HandledExternally[]>;
  /** Clear source notifications whose card is already closed here (archive in
   * Linear). The pipeline decides which; the adapter only writes. Returns how
   * many were cleared. */
  drainInbox?(ids: string[]): Promise<number>;
}

/** One open card as the pipeline knows it, for SourceAdapter.checkHandled. */
export interface OpenCardRef {
  id: string;
  kind: string;
  /** the card's own time (last message / activity), epoch ms */
  ts: number;
  /** when this app first stored the card, epoch ms */
  createdAt: number;
  /** the card is waiting here until this time (epoch ms), if it is. A source
   * that mirrors the wait (Linear snoozes the notification) hides the item
   * from its own listing meanwhile, so absence proves nothing for it. */
  snoozedUntil?: number | null;
  sourceMeta: Record<string, unknown>;
}

/** A card the source says the person already dealt with there. */
export interface HandledExternally {
  id: string;
  /** one sentence for the audit log and the card's decision trail */
  evidence: string;
}

export type AiTaskKind = DigestAction;

export interface Enricher {
  digest(items: CanonicalItem[], ctx: MemorySnapshot): Promise<(Digest & { id: string })[]>;
  runAction(item: CanonicalItem, kind: AiTaskKind, ctx: MemorySnapshot): Promise<string>;
}

export interface Policy {
  score(item: CanonicalItem, rules: RuleSet): Scored;
}

/* ============================================================
 * Linear vocabulary shared by the adapter, the policy engine and the
 * client, defined once so the copies cannot drift apart. It lives here
 * because core has no heavy dependencies: importing the Linear adapter into a
 * client component just to read a label would pull @linear/sdk into the
 * browser bundle.
 * ============================================================ */

/** Linear's numeric priority scale, in Linear's own order. */
export const LINEAR_PRIORITIES: readonly { value: number; label: string }[] = [
  { value: 0, label: "No priority" },
  { value: 1, label: "Urgent" },
  { value: 2, label: "High" },
  { value: 3, label: "Medium" },
  { value: 4, label: "Low" },
];

/** Workflow state types that mean the issue is closed. The app moves an issue
 * INTO one of these only on an explicit owner action (the card's Cancel with a
 * typed reason) — never on its own. */
export const CLOSED_STATE_TYPES: ReadonlySet<string> = new Set(["completed", "canceled"]);

export function isClosedStateType(type: string | null | undefined): boolean {
  return CLOSED_STATE_TYPES.has(type ?? "");
}
