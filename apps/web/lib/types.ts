import type { SyncErrorKind } from "@mission-control/core";
import type { Band, Digest, Msg, Source } from "@mission-control/core";

/** Everything the client stage needs for one card. Server computes
 * scoring/banding/freshness via the Policy port. */
export interface FeedCard {
  id: string;
  source: Source;
  kind: string;
  title: string;
  fromName: string;
  /** the sender's company when they are outside the org ("vela.example") — the
   * context that makes "Carla sent me an email" readable */
  fromOrg?: string;
  channel?: string;
  ts: number;
  firstTs?: number;
  createdTs?: number;
  snippet: string;
  thread?: Msg[];
  transcript?: Msg[];
  full?: string;
  url: string;
  /** an invoice is waiting on this person's approval — set by core's
   * invoiceDecision, the same predicate that stops it being auto-read */
  invoiceAsk?: boolean;
  sourceMeta: Record<string, unknown>;
  digest: Digest | null;
  band: Band;
  score: number;
  why: string[];
  fresh: boolean;
  /** the `ts` of the version the viewer last looked at (the seen map,
   * lib/feed.ts): a card whose `ts` is newer has something unseen. Absent = no
   * seen state at all (nothing is marked new). */
  seenTs?: number;
  state: string; // open | done
  snoozedUntil: number | null;
  wokeFromWaiting: boolean;
  /** absent on Linear triage/assigned cards — "Not relevant" there must not
   * teach a person-mute (it would hide that person's whole triage queue) */
  muteKey?: string;
  count?: number;
  /** why a Linear notification surfaced this card ("Dane commented", "@mention"…) */
  notificationReason?: string;
  /** the AI brief for this card is stale or missing (drives the pending poll) */
  digestPending?: boolean;
  /** what the assistant would do with it (core proposeFor), and why */
  proposal?: import("@mission-control/core").Proposal;
  /** a closed card: who closed it (the assistant by itself, the viewer in
   * the app, or the source) */
  closedBy?: "assistant" | "you" | "source";
}

export interface FeedMeta {
  /** what the assistant did by itself today (the viewer's day), per kind, and
   * how much yesterday, in one glance */
  activity?: {
    today: { email: number; linear: number; backlog: number; rule: number; total: number };
    yesterday: number;
  };
  snoozeHour: number;
  pendingEnrichment: number;
  aiAvailable: boolean;
  sources: Record<string, boolean>; // adapterId -> credentials present
  /** when this user's sources were last swept (epoch ms) — the header's
   * "up to date" truth */
  lastSyncTs?: number;
  /** sources whose last sweep failed (a dead credential, a revoked scope) —
   * the header turns these into a persistent "needs attention" chip, because a
   * lane that fails silently just looks like a quiet day */
  sourceHealth?: Record<string, SourceHealthEntry>;
  /** the DEPLOYED app version; an open tab compares it with its own bundle
   * and offers a reload when a newer version shipped */
  version?: string;
  /** this viewer is the instance owner — with an admin role, it shows the
   * Workspace entry in the account menu */
  isOwner: boolean;
  /** the viewer's role in their workspace; admins reach /admin */
  workspaceRole?: "admin" | "member";
}

export interface FeedResponse {
  cards: FeedCard[];
  meta: FeedMeta;
}

/** One lane's state in `sync.health` (app_settings). Written by runSyncPass,
 * read by the feed (header chip) and the Connections page. `failures` counts
 * consecutive failed sweeps; a clean sweep deletes the entry. */
export interface SourceHealthEntry {
  error?: string;
  warning?: string;
  kind?: SyncErrorKind;
  failures?: number;
  ts: number;
}

/** A card's lazily fetched full content (/api/items/<id>/full): the whole
 * email thread, or a Linear issue's description, discussion and attachments. */
export type FullContent = {
  full?: { from: string; me?: boolean; ts: number; text: string; html?: string }[];
  detail?: {
    description: string;
    /** every comment (the newest 100), oldest first; md is the original
     * markdown, parentId puts a reply under its comment */
    comments: { from: string; me?: boolean; ts: number; text: string; images?: string[]; md?: string; id?: string; parentId?: string }[];
    /** status, assignee, priority and title changes, in words */
    events?: { ts: number; by: string; text: string }[];
    children?: { identifier: string; title: string; state: string; url: string }[];
    attachments: { title: string; url: string }[];
  };
  /** the fetch failed. Without this a Gmail card would show "Loading full
   * email…" forever: an empty `full` array is the same as in-flight. */
  error?: string;
};
