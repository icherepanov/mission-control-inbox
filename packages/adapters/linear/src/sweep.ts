import type { AdapterContext, CanonicalItem } from "@mission-control/core";
import { CLOSED_STATE_TYPES } from "@mission-control/core";
import { lazy, nameOf, ownerLinearEmail, toMs, DAY_MS, triageTeamFilter } from "./client";
import { archiveNotifications } from "./write-back";
import type { LinearClientLike, LinearIssueNode, LinearNotificationNode } from "./types";
import {
  NOTIF_WEIGHT_RANK,
  classifyNotification,
  describeNotifType,
  isBotActor,
  namesHandle,
} from "./notification-rules";
import { type MergedIssue, buildItem, buildNotificationItem } from "./cards";

/* ------------------------------------------------------------
 * inbox walk. Linear's NotificationFilter has no read/unread field, so the
 * only way to see every unread notification is to page through the window and
 * filter client-side. Reading a single page would silently strand everything
 * older than the newest notifications: on a busy workspace, only a few days.
 * ---------------------------------------------------------- */

const INBOX_PAGE = 100;
const INBOX_MAX_PAGES = 6;
/** How far back the unread walk reaches. Deliberately wider than
 * linear.lookbackDays: an unread notification stays actionable regardless of
 * age, and leaving one unseen is the exact failure this walk exists to prevent. */
const INBOX_WINDOW_DAYS = 30;

interface InboxWalk {
  unread: LinearNotificationNode[];
  /** true when the walk reached the end of the window (no page cap hit):
   * only then may absence from the inbox be read as "handled in Linear" */
  complete: boolean;
  scanned: number;
}

async function walkInbox(client: LinearClientLike, now: number): Promise<InboxWalk> {
  const gte = new Date(now - INBOX_WINDOW_DAYS * DAY_MS).toISOString();
  const unread: LinearNotificationNode[] = [];
  let after: string | null = null;
  let pages = 0;
  let scanned = 0;
  let complete = true;
  for (;;) {
    const conn = await client.notifications({
      first: INBOX_PAGE,
      after,
      filter: { createdAt: { gte } },
    });
    scanned += conn.nodes.length;
    for (const n of conn.nodes) if (n.readAt == null) unread.push(n);
    pages++;
    const info = conn.pageInfo;
    // fixtures return no pageInfo → single page, and that IS the whole inbox
    if (!info?.hasNextPage || !info.endCursor) break;
    if (pages >= INBOX_MAX_PAGES) {
      complete = false;
      break;
    }
    after = info.endCursor;
  }
  return { unread, complete, scanned };
}

/* ------------------------------------------------------------
 * the three-lane sweep, merged PER ISSUE (never per notification)
 * ---------------------------------------------------------- */

export interface SweepInboxStats {
  /** unread notifications found in the window */
  unread: number;
  /** unread notifications that became (or joined) a card */
  surfaced: number;
  /** unread notifications marked read in Linear as noise */
  cleaned: number;
  /** snoozed in Linear: the owner already parked them there */
  snoozed: number;
  /** notifications that reached neither state. MUST stay 0. */
  stranded: number;
  /** whether the person lets the app write to this inbox (autoClear.linear):
   * off, nothing is cleaned or drained and noise becomes quiet cards. The
   * log must say which, or "cleaned: 0" is unreadable */
  managed?: boolean;
  /** tickets in the triage team's triage status. 0 while the team holds some
   * means the lookup broke (a renamed team, for example), and an empty lane
   * closes every triage card */
  triage?: number;
}

export async function sweep(
  client: LinearClientLike,
  ctx: AdapterContext,
  windowStart: Date,
): Promise<{
  items: CanonicalItem[];
  dismissed: number;
  /** what `dismissed` counts, one per write, with the rule, for the audit log */
  cleared: { id: string; rule: string; ref?: string }[];
  inbox: SweepInboxStats;
  reconcile?: { kinds: string[]; presentIds: string[] };
  /** unread notifications that became cards (only when the inbox is managed) */
  inboxUnread: { id: string; createdAt: number }[];
}> {
  const gte = windowStart.toISOString();
  const [walk, mine, triage] = await Promise.all([
    // lane a: the user's actual Linear inbox, every unread one of them
    walkInbox(client, Date.now()),
    // lane b: standing query, issues assigned to owner updated in window
    client.issues({
      first: 50,
      includeArchived: false,
      filter: {
        assignee: { email: { eq: ctx.config.owner.linearUserEmail ?? ctx.config.owner.email } },
        updatedAt: { gte },
      },
    }),
    // lane c: team-triage, ALL open issues in the triage team's triage
    // status. No updatedAt window: triage is a standing "needs routing"
    // backlog the owner works through, so items that have sat untouched
    // for weeks must still surface (they'd otherwise never be pulled).
    // No triage team configured: this person routes no queue, so no lane.
    ctx.config.linear.triageTeam.trim()
      ? client.issues({
          first: 100,
          includeArchived: false,
          filter: {
            team: triageTeamFilter(ctx.config.linear.triageTeam),
            state: { name: { eq: ctx.config.linear.triageStatus } },
          },
        })
      : { nodes: [] as LinearIssueNode[] },
  ]);

  const byIssue = new Map<string, MergedIssue>();
  const upsert = (
    issue: LinearIssueNode,
    origin: "triage" | "assigned" | "notif",
  ): MergedIssue => {
    let m = byIssue.get(issue.id);
    if (!m) {
      m = {
        issue,
        fromTriageLane: origin === "triage",
        fromAssignedLane: origin === "assigned",
        notifSignal: false,
        notificationTypes: [],
        lastActorTs: 0,
      };
      byIssue.set(issue.id, m);
    } else {
      m.fromTriageLane = m.fromTriageLane || origin === "triage";
      m.fromAssignedLane = m.fromAssignedLane || origin === "assigned";
      if (toMs(issue.updatedAt) > toMs(m.issue.updatedAt)) m.issue = issue;
    }
    return m;
  };

  for (const issue of mine.nodes) upsert(issue, "assigned");
  // lane c: every ticket in the team's Triage, whoever it is assigned to: a
  // ticket with an assignee that still sits in Triage can still need routing.
  for (const issue of triage.nodes) upsert(issue, "triage");

  // lane a: triage the inbox. Signal notifications surface (and set the
  // reason); noise (bots, reactions, Linear's own announcements, closures the
  // owner isn't accountable for) is collected to be marked read in Linear.
  // Every unread notification must leave this loop in exactly one of those two
  // states: `stranded` counts the ones that didn't, and must stay 0.
  /* OPT-IN. Without the user's flag this sweep writes NOTHING to Linear: no
   * noise dismissal, no ack of the notifications it turns into cards. Noise
   * then surfaces as a low-weight card instead, so the either/or invariant
   * (surfaced or cleaned) still holds with zero external writes. An inbox must
   * never mark itself read without its owner's consent. */
  const manage = ctx.autoClear?.linear === true;
  const dismissIds: string[] = [];
  const cleared: { id: string; rule: string; ref?: string }[] = [];
  const stats: SweepInboxStats = {
    unread: walk.unread.length,
    surfaced: 0,
    cleaned: 0,
    snoozed: 0,
    stranded: 0,
    managed: manage,
    triage: triage.nodes.length,
  };
  const looseNotifs: CanonicalItem[] = [];
  /** every unread notification that became (part of) a card, for the drain */
  const surfacedUnread: { id: string; createdAt: number }[] = [];
  const inbox = [...walk.unread].sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt));
  for (const n of inbox) {
    // snoozed in Linear = the owner already parked it there; Linear will
    // resurface it when the snooze expires, so neither state applies yet
    if (n.snoozedUntilAt && toMs(n.snoozedUntilAt) > Date.now()) {
      stats.snoozed++;
      continue;
    }
    const issue = await lazy(n.issue);
    const actor = await lazy(n.actor);
    const comment = await lazy(n.comment);
    const [state, assignee, creator] = issue
      ? await Promise.all([lazy(issue.state), lazy(issue.assignee), lazy(issue.creator)])
      : [undefined, undefined, undefined];
    const ownerEmail = ownerLinearEmail(ctx);
    const ownerIsAssignee = (assignee?.email ?? "").toLowerCase() === ownerEmail && !!assignee?.email;
    const ownerInvolved =
      ownerIsAssignee ||
      ((creator?.email ?? "").toLowerCase() === ownerEmail && !!creator?.email);
    let cls = classifyNotification({
      type: n.type,
      actorName: nameOf(actor),
      isBot: isBotActor(actor),
      issueClosed: CLOSED_STATE_TYPES.has(state?.type ?? ""),
      issueCanceled: (state?.type ?? "") === "canceled",
      ownerInvolved,
      ownerIsAssignee,
      hasIssue: !!issue,
      subtitle: n.subtitle ?? "",
      namesOwner: namesHandle(comment?.body, ownerEmail.split("@")[0] ?? ""),
      issueInTriage: (state?.type ?? "") === "triage",
    });

    if (!cls.surface) {
      if (!(cls.autoRead && n.id)) {
        stats.stranded++;
        continue;
      }
      if (manage) {
        dismissIds.push(n.id);
        cleared.push({
          id: n.id,
          rule: cls.rule ?? "noise",
          ...(issue?.identifier ? { ref: issue.identifier } : n.title ? { ref: n.title } : {}),
        });
        continue; // don't surface noise
      }
      // not managed: the noise becomes a quiet card, and Linear is not touched
      const actorName = nameOf(actor);
      const who = actorName && actorName !== "?" ? actorName : "Someone";
      cls = {
        surface: true,
        autoRead: false,
        reason: `${who}: ${describeNotifType(n.type)}`,
        weight: "watch",
      };
    }
    stats.surfaced++;
    if (manage && n.id) surfacedUnread.push({ id: n.id, createdAt: toMs(n.createdAt) });

    // no issue behind it (pull request, project, document, customer need) →
    // its own card built from the notification's own title/subtitle/url
    if (!issue) {
      looseNotifs.push(buildNotificationItem(ctx, n, actor, cls.reason, cls.weight));
      continue;
    }

    const m = upsert(issue, "notif");
    m.notifSignal = true;
    m.notificationTypes.push(n.type);
    if (n.id) (m.notificationIds ??= []).push(n.id);
    // keep the strongest reason
    if (!m.notifWeight || NOTIF_WEIGHT_RANK[cls.weight] > (NOTIF_WEIGHT_RANK[m.notifWeight] ?? 0)) {
      m.notifWeight = cls.weight;
      m.notifReason = cls.reason;
    }
    const nTs = toMs(n.createdAt);
    if (actor && nTs >= m.lastActorTs) {
      m.lastActor = actor;
      m.lastActorTs = nTs;
    }
  }

  // auto-dismiss the noise in Linear (best-effort, and only when opted in).
  // Same per-id tolerance as every other read-marking: a client without
  // notificationUpdate marks 0, which the stranded count below picks up.
  // Archived, not just read: a read notification still sits in the Linear
  // inbox list, so "managed" noise kept the inbox there full. Archive is what
  // Linear's own Done does, and it stays recoverable under Archive there.
  // A notification the API will not archive is at least read.
  const dismissRes = dismissIds.length
    ? await archiveNotifications(client, dismissIds)
    : { archived: 0, readOnly: 0 };
  const dismissed = dismissRes.archived + dismissRes.readOnly;
  stats.cleaned = dismissed;
  // A dismissal that failed (or a client with no notificationUpdate at all)
  // leaves the notification unread in Linear and invisible here, which is
  // exactly the stranded state. Count it, so the invariant cannot be reported
  // as satisfied when it isn't.
  stats.stranded += dismissIds.length - dismissed;

  // emit: triage-queue + assigned + issues with a real notification signal +
  // the issue-less notifications. (an issue that only had noise notifications
  // never entered byIssue.)
  // parallel so every issue's comments() lands in one batcher flush
  const issueItems: CanonicalItem[] = await Promise.all(
    [...byIssue.values()]
      .filter((m) => m.fromTriageLane || m.fromAssignedLane || m.notifSignal)
      .map((merged) => buildItem(ctx, merged)),
  );
  const items = [...issueItems, ...looseNotifs];
  items.sort((a, b) => b.ts - a.ts);

  // external-read reconciliation: the triage lane fully enumerates the
  // routing queue and the inbox lane fully enumerates pending notifications,
  // so an open issue_triage card whose issue left Triage, or an
  // issue_watch card whose notification was read in Linear, is absent here
  // and should auto-resolve. Guarded on pagination completeness.
  // Only the TRIAGE lane reconciles. It independently enumerates the routing
  // queue, so an issue routed out of Triage is genuinely handled.
  //
  // issue_watch / notification do not reconcile by ABSENCE here: the walk
  // only sees unread notifications, and a notification can leave that set
  // for reasons other than the person reading it. They are checked by id
  // instead, in checkHandled (source.ts), against the notification's own
  // readAt. That is the person's, because this app never marks a notification
  // read just for becoming a card: such an ack would make "no longer unread"
  // our own footprint.
  const reconcileKinds: string[] = [];
  const hasTriageLane = !!ctx.config.linear.triageTeam.trim();
  if (hasTriageLane && triage.nodes.length < 100) reconcileKinds.push("issue_triage");
  const reconcile =
    reconcileKinds.length > 0
      ? { kinds: reconcileKinds, presentIds: items.map((i) => i.id) }
      : undefined;

  return { items, dismissed, cleared, inbox: stats, reconcile, inboxUnread: surfacedUnread };
}
