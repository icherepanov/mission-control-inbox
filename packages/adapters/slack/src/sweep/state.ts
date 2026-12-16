import type { SlackClientLike, SweepDeps } from "../client";
import type { NormalizedSlackMsg } from "../grouping";
import { NAME_RETRY_MS } from "../limits";

/* ============================================================
 * What the lanes of one sweep share. sweep() builds it once and hands it to
 * every step in order; a step reads what the steps before it left here and
 * adds its own.
 * ============================================================ */

/** one search.messages match */
export type SearchMatch = NonNullable<
  NonNullable<Awaited<ReturnType<SlackClientLike["search"]["messages"]>>["messages"]>["matches"]
>[number];

export interface SweepState {
  client: SlackClientLike;
  ctx: SweepDeps["ctx"];
  ownerSlackId: string;
  sinceMs: number;
  dmSeen: Record<string, number>;
  /** every message the lanes found, grouped into cards at the end */
  pool: NormalizedSlackMsg[];
  resolveName: (userId: string, fallback?: string) => Promise<string>;
  mentionsOwner: (text: string) => boolean;
  /** the window's first day, for search's `after:` */
  afterDay: string;
  // Lane isolation: a failure in one lane must not discard the other lane's
  // work. If BOTH fail throwIfNothingSucceeded rethrows, so invalid_auth /
  // missing_scope stays a loud sweep error instead of becoming permanent
  // silent emptiness.
  searchFailed: boolean;
  /** kept separately: lastErr is overwritten by each per-channel failure, and
   * the search lane's error is the root cause worth reporting */
  searchErr: unknown;
  lastErr: unknown;
  /** searches for messages that reach the owner without "<@ID>" */
  addressedQueries: { query: string; markup: string; kind: "group" | "broadcast" }[];
  /** mentions that may need surrounding context fetched */
  contextTargets: {
    channelId: string;
    channelName: string;
    channelType: NormalizedSlackMsg["channelType"];
    ts: string;
    tsMs: number;
    threadTs: string | null;
  }[];
  /** (a1): the token lacks usergroups:read (a warning, not a failure) */
  groupsMissingScope: boolean;
  /** (a2): conversations whose context was read; (a3) skips them */
  seenContextRoots: Set<string>;
  /** (b): the DMs and group DMs to read, newest message seen in each */
  dmChannels: Map<
    string,
    { type: NormalizedSlackMsg["channelType"]; newestMs: number }
  >;
  dmSearchFailed: boolean;
  listFailed: boolean;
  /** DM history reads tried and failed, for the "nothing succeeded" check */
  attempted: number;
  channelFailures: number;
}

export function newSweepState(
  deps: SweepDeps,
  sinceMs: number,
  prev: { dmSeen?: Record<string, number> },
): SweepState {
  const { client, ctx, ownerSlackId, userNames, nameFailedAt } = deps;
  const dmSeen = prev.dmSeen ?? {};
  const pool: NormalizedSlackMsg[] = [];

  const resolveName = (userId: string, fallback?: string): Promise<string> => {
    if (!userId) return Promise.resolve(fallback || "?");
    // A cached FAILURE is retried after a cooldown. Evicting it immediately
    // would turn a permanently failing lookup into one API call per message;
    // never evicting would pin the raw user id as someone's name for the
    // adapter's whole lifetime.
    const failed = nameFailedAt.get(userId);
    if (failed !== undefined && Date.now() - failed > NAME_RETRY_MS) {
      userNames.delete(userId);
      nameFailedAt.delete(userId);
    }
    let p = userNames.get(userId);
    if (!p) {
      p = client.users
        .info({ user: userId })
        .then(
          (res) =>
            res.user?.real_name ||
            res.user?.profile?.display_name ||
            res.user?.name ||
            fallback ||
            userId,
        )
        .catch(() => {
          nameFailedAt.set(userId, Date.now());
          return fallback || userId;
        });
      userNames.set(userId, p);
    }
    return p;
  };

  const mentionsOwner = (text: string) => text.includes(`<@${ownerSlackId}>`);

  /* `after:` filters by day, so pad one day back to make the window
   * inclusive. */
  const afterDay = new Date(sinceMs - 86_400_000).toISOString().slice(0, 10);

  return {
    client,
    ctx,
    ownerSlackId,
    sinceMs,
    dmSeen,
    pool,
    resolveName,
    mentionsOwner,
    afterDay,
    searchFailed: false,
    searchErr: undefined,
    lastErr: undefined,
    addressedQueries: [
      { query: "@here", markup: "<!here", kind: "broadcast" },
      { query: "@channel", markup: "<!channel", kind: "broadcast" },
      { query: "@everyone", markup: "<!everyone", kind: "broadcast" },
    ],
    contextTargets: [],
    groupsMissingScope: false,
    seenContextRoots: new Set<string>(),
    dmChannels: new Map(),
    dmSearchFailed: false,
    listFailed: false,
    attempted: 0,
    channelFailures: 0,
  };
}
