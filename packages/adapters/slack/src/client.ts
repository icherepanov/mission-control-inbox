import type {
  ConversationsHistoryResponse,
  ConversationsListResponse,
  SearchMessagesResponse,
  UsersInfoResponse,
} from "@slack/web-api";
import type { AdapterContext } from "@mission-control/core";

/* ============================================================
 * Client port — the minimal WebClient surface this adapter uses.
 * The real @slack/web-api WebClient satisfies it structurally;
 * contract tests inject a fixture-backed fake so nothing hits
 * the network.
 * ============================================================ */

export interface SlackClientLike {
  search: {
    messages(args: {
      query: string;
      count?: number;
      sort?: "score" | "timestamp";
      sort_dir?: "asc" | "desc";
      page?: number;
    }): Promise<SearchMessagesResponse>;
  };
  conversations: {
    list(args: {
      types?: string;
      limit?: number;
      cursor?: string;
      exclude_archived?: boolean;
    }): Promise<ConversationsListResponse>;
    history(args: {
      channel: string;
      oldest?: string;
      /** upper ts bound — used to fetch the messages BEFORE a mention */
      latest?: string;
      inclusive?: boolean;
      limit?: number;
      cursor?: string;
    }): Promise<ConversationsHistoryResponse>;
    /** optional: thread fetch, so a threaded mention carries the whole
     * conversation instead of arriving as one context-free line */
    replies?(args: {
      channel: string;
      ts: string;
      limit?: number;
    }): Promise<ConversationsHistoryResponse>;
    /** optional: per-channel read cursor for external-read reconciliation */
    info?(args: {
      channel: string;
    }): Promise<{ ok?: boolean; channel?: { id?: string; last_read?: string } }>;
  };
  users: {
    info(args: { user: string }): Promise<UsersInfoResponse>;
  };
  /** optional: the user groups (e.g. @marketing) the owner is in, so a group
   * mention counts like one by name. Needs usergroups:read. */
  usergroups?: {
    list(args: { include_users?: boolean }): Promise<{
      ok?: boolean;
      usergroups?: { id?: string; handle?: string; users?: string[] }[];
    }>;
  };
  /** optional: workspace identity. Its `url` is the archive host every
   * synthesized message link is built on, and the only source for it when a
   * sweep saw no search permalink of its own (a DM-only sweep). One call, once
   * per workspace — the result rides in the cursor from then on. */
  auth?: {
    test(): Promise<{ url?: string }>;
  };
}

export interface SweepDeps {
  client: SlackClientLike;
  ctx: AdapterContext;
  ownerSlackId: string;
  /** display names, cached across sweeps (see createSlackSourceWithClient) */
  userNames: Map<string, Promise<string>>;
  /** when a name lookup last failed, so a permanent failure is retried
   * occasionally rather than on every single message */
  nameFailedAt: Map<string, number>;
}
