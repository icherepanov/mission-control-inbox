import {
  assistantCounts,
  closedBy,
  ensureMembership,
  getSettings,
  listFeed,
  loadAppliedJudgeSignals,
  setSetting,
  startSeen,
  type SeenMap,
} from "@mission-control/db";
import { proposalInputFor, proposeFor } from "@mission-control/core";
import { getAiSetup } from "@/lib/ai";
import { seenTsFor } from "@/lib/attention";
import { buildCards } from "@/lib/cards";
import { APP_VERSION } from "@/lib/version";
import { loadCredentials, loadRules, resolveUserContext, services, sourceStatus } from "@/lib/services";
import { instanceIdentity, isOwnerEmail } from "@/lib/session";
import { openedKey, seenKey, syncHealthKey, syncLastKey } from "@/lib/settings-keys";
import { shouldStampOpen, type OpenedStamp } from "@/lib/inactive";
import type { FeedResponse, SourceHealthEntry } from "@/lib/types";


/** The feed for one person: every card with its brief, score and the
 * assistant's proposal, plus the meta the screen needs. One builder for the
 * app's /api/feed and anything else that needs the same cards.
 *
 * Two rounds of queries, not eight: everything that needs only the userId
 * goes out at once, then the two reads that need its answers (the ruleset
 * needs the profile's config, the judge's answers need its mode). The feed
 * runs on every poll, and every poll pays for each sequential round trip. */
export async function loadFeed(userId: string, opts: { tzOffsetMin?: number } = {}): Promise<FeedResponse> {
  const { db } = services();
  // the start of the viewer's today and yesterday, in their own time zone
  const DAY = 86_400_000;
  const offset = (opts.tzOffsetMin ?? 0) * 60_000;
  const today = new Date(Math.floor((Date.now() - offset) / DAY) * DAY + offset);
  const yesterday = new Date(today.getTime() - DAY);
  const syncKeys = [syncLastKey(userId), syncHealthKey(userId), seenKey(userId), openedKey(userId)];
  const [{ cfg, profile }, feed, creds, ai, membership, settings] = await Promise.all([
    resolveUserContext(db, userId),
    listFeed(db, userId),
    loadCredentials(db, userId),
    getAiSetup(db, userId),
    // one indexed read on the common path; on a person's first request it
    // also creates their membership
    ensureMembership(db, userId, instanceIdentity()).catch(() => null),
    getSettings<unknown>(db, syncKeys),
  ]);
  const doneIds = feed.filter((f) => f.state === "done").map((f) => f.item.id);
  const [rules, judge, closers, doneToday, doneYesterday] = await Promise.all([
    loadRules(userId, cfg, profile),
    /* The judge's answers, and only when it is switched on: nothing at all
     * while it is off or in shadow. */
    ai.judge.mode === "on" ? loadAppliedJudgeSignals(db, userId, "on").catch(() => undefined) : undefined,
    // who closed each card in Closed today, and what the assistant did by itself
    closedBy(db, userId, doneIds).catch(() => new Map()),
    assistantCounts(db, userId, today).catch(() => null),
    assistantCounts(db, userId, yesterday, today).catch(() => null),
  ]);
  const lastSync = (settings.get(syncKeys[0]) ?? {}) as { ts?: number };
  // sources whose last sweep FAILED (runSyncPass writes it, success clears
  // it): a dead credential must be a banner, not a log line
  const sourceHealth = (settings.get(syncKeys[1]) ?? {}) as Record<string, SourceHealthEntry>;
  // what the viewer has seen. The first feed ever starts the map: everything already
  // here counts as seen, so day one does not light up every row
  let seen = settings.get(syncKeys[2]) as SeenMap | undefined;
  if (!seen) {
    seen = { since: Date.now(), ids: {} };
    await startSeen(db, syncKeys[2], seen.since).catch(() => {});
  }
  // the app was opened: the cron keeps sweeping this person (lib/inactive)
  if (shouldStampOpen(settings.get(syncKeys[3]) as OpenedStamp | undefined)) {
    await setSetting(db, syncKeys[3], { ts: Date.now() }).catch(() => {});
  }

  // the owner's own domain decides who counts as an outside sender;
  // userId IS the viewer's email, so Gmail links open their own mailbox
  const ownDomain = cfg.owner.email.split("@")[1]?.toLowerCase();
  const cards = buildCards(feed, rules, ownDomain, userId, judge);
  // every card carries the assistant's proposal, from the stored item (the
  // card has no description), exactly as the executor computes it
  const { routing } = cfg;
  cards.forEach((c, i) => {
    c.proposal = proposeFor(proposalInputFor(feed[i].item, feed[i].digest, routing));
    c.seenTs = seenTsFor(c, seen.ids?.[c.id] ?? seen.since);
    const by = c.state === "done" ? closers.get(c.id) : undefined;
    if (by) {
      c.closedBy = by.by;
    }
  });

  return {
    cards,
    meta: {
      snoozeHour: rules.snoozeHour,
      pendingEnrichment: cards.filter((c) => c.digestPending).length,
      ...(doneToday ? { activity: { today: doneToday, yesterday: doneYesterday?.total ?? 0 } } : {}),
      aiAvailable: ai.available,
      sources: sourceStatus(creds),
      isOwner: isOwnerEmail(userId),
      ...(membership ? { workspaceRole: membership.role } : {}),
      ...(lastSync.ts ? { lastSyncTs: lastSync.ts } : {}),
      ...(Object.keys(sourceHealth).length ? { sourceHealth } : {}),
      // the DEPLOYED version: an older bundle in a long-lived tab sees the
      // mismatch and offers a one-click reload
      version: APP_VERSION,
    },
  };
}
