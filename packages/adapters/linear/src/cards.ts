import type { AdapterContext, CanonicalItem, Msg } from "@mission-control/core";
import {
  CanonicalItemSchema,
  type LinearMeta,
  contentHash,
  imageUrls,
  stripMd,
} from "@mission-control/core";
import { SWEEP_COMMENTS } from "./resolved-client";
import { lazy, nameOf, ownerLinearEmail, toMs } from "./client";
import type { LinearIssueNode, LinearNotificationNode, LinearUserRef } from "./types";

/** updatedAt sits within this of the owner's newest comment → the "update"
 * IS that comment (Linear stamps both in one transaction; the slack absorbs
 * clock drift between the two writes). */
const OWN_ACTIVITY_EPS_MS = 90_000;

/* ------------------------------------------------------------
 * issue -> CanonicalItem mapping
 * ---------------------------------------------------------- */

export interface MergedIssue {
  issue: LinearIssueNode;
  /** issue arrived via the team-triage lane (drives snippet prefix) */
  fromTriageLane: boolean;
  /** issue arrived via the assigned-to-owner lane */
  fromAssignedLane: boolean;
  /** issue surfaced by at least one RELEVANT notification (signal) */
  notifSignal: boolean;
  /** human reason for the strongest notification ("@mention by Dane"…) */
  notifReason?: string;
  /** weight bucket for scoring: mention|assign|due|comment|watch */
  notifWeight?: string;
  /** notification types collected from the inbox lane, oldest first */
  notificationTypes: string[];
  /** unread inbox notification ids behind this card — marked read in
   * Linear when the owner handles the card in the app (outbound sync) */
  notificationIds?: string[];
  /** actor of the newest inbox notification for this issue */
  lastActor?: LinearUserRef;
  lastActorTs: number;
}

export async function buildItem(ctx: AdapterContext, merged: MergedIssue): Promise<CanonicalItem> {
  const { issue } = merged;
  const [state, assignee, creator, project, team] = await Promise.all([
    lazy(issue.state),
    lazy(issue.assignee),
    lazy(issue.creator),
    lazy(issue.project),
    lazy(issue.team),
  ]);

  const ownerEmail = ownerLinearEmail(ctx);
  const isMine = (assignee?.email ?? "").toLowerCase() === ownerEmail && !!assignee?.email;
  // kind: actual Triage-status = routing queue; assigned to me = mine;
  // otherwise it only surfaced via a notification = awareness ("watch")
  const inTriageStatus = (state?.type ?? "") === "triage";
  const kind = isMine
    ? "issue_mine"
    : inTriageStatus || merged.fromTriageLane
      ? "issue_triage"
      : "issue_watch";

  const status = state?.name ?? "";
  const dueDate = issue.dueDate ? String(issue.dueDate).slice(0, 10) : "";
  const projectName = project?.name ?? "";
  const desc = stripMd(issue.description ?? "").slice(0, 240);
  const snippet =
    `${merged.fromTriageLane ? `[${team?.key || ctx.config.linear.triageTeam} Triage] ` : ""}` +
    `${status}${dueDate ? " · due " + dueDate : ""}${projectName ? " · " + projectName : ""} — ${desc}`;

  const title = `${issue.identifier} · ${issue.title}`;
  let ts = toMs(issue.updatedAt);
  const firstTs = toMs(issue.createdAt);
  const actor = merged.lastActor ?? creator;

  // The CURRENT state of an issue usually lives in its discussion, not the
  // original description. Ship the newest comments as body.thread so the brief
  // reads where the task got to. Every swept issue gets them, not only the
  // recently active: comments arrive in one batched query (resolved-client),
  // and a quiet task without its thread gets a new content hash and is briefed
  // again from the description alone.
  let thread: Msg[] = [];
  if (typeof issue.comments === "function") {
    try {
      const cc = await issue.comments({ first: SWEEP_COMMENTS });
      const ownerMail = ownerEmail;
      thread = (
        await Promise.all(
          (cc.nodes ?? []).map(async (c) => {
            const u = await lazy(c.user);
            const mail = (u?.email ?? "").toLowerCase();
            const images = imageUrls(c.body);
            return {
              from: nameOf(u),
              ...(mail && mail === ownerMail ? { me: true } : {}),
              ts: toMs(c.createdAt),
              // full body, no clip: the card shows this text as the discussion
              // preview, and a comment cut mid-sentence loses exactly the part
              // that carries the decision (the digest prompt clamps its own
              // payload, so prompt cost stays bounded)
              text: stripMd(c.body),
              ...(images.length ? { images } : {}),
            };
          }),
        )
      ).filter((m) => m.text.trim());
      thread.sort((a, b) => a.ts - b.ts);
    } catch {
      /* comments unavailable: description only */
    }
  }

  // THE OWNER'S OWN REPLY IS NOT AN UPDATE. updatedAt bumps when the owner
  // comments, the upsert sees a strictly newer ts and reopens the card they
  // just handled, so they review it twice, the second time with only their own
  // words in it (Gmail avoids the same loop by timestamping from the last
  // NON-owner message). When the newest comment is theirs and it is what the
  // updatedAt bump amounts to, the card keeps the time of the last foreign
  // activity instead. The epsilon covers write-to-write drift; a later bump
  // (someone else edits, changes status) lands outside it and still surfaces.
  const newest = thread[thread.length - 1];
  if (newest?.me && Math.abs(ts - newest.ts) < OWN_ACTIVITY_EPS_MS) {
    const lastForeign = [...thread].reverse().find((m) => !m.me);
    ts = lastForeign ? lastForeign.ts : firstTs;
  }
  const fullBody = issue.description ?? "";

  const item: CanonicalItem = {
    id: `linear:${issue.id}`,
    userId: ctx.userId,
    source: "linear",
    kind,
    title,
    from: {
      name: nameOf(actor),
      ...(actor?.email ? { email: actor.email } : {}),
      ...(actor?.id ? { externalId: actor.id } : {}),
    },
    ts,
    firstTs,
    body: {
      snippet,
      ...(thread.length ? { thread } : {}),
      ...(fullBody.trim() ? { full: fullBody } : {}),
    },
    urls: { canonical: issue.url, related: [] },
    sourceMeta: {
      key: issue.identifier,
      statusType: state?.type ?? "",
      status,
      dueDate: issue.dueDate ?? null,
      priority: issue.priority ?? 0,
      project: projectName,
      assignee: assignee ? nameOf(assignee) : "",
      created: firstTs,
      // what the routing proposals read: a subtask follows its parent, labels
      // map work to its owner, and creators use priorities differently
      ...(issue.parentIdentifier ? { parent: issue.parentIdentifier } : {}),
      ...(issue.labelNames?.length ? { labels: issue.labelNames } : {}),
      ...(creator ? { creator: nameOf(creator) } : {}),
      // The issue's team. It must be written by the SWEEP: each sweep replaces
      // sourceMeta wholesale, so a value set only by the routing panel's
      // optimistic patch would be wiped, and route-suggest would silently fall
      // back to the configured triage team for every card.
      ...(team?.name ? { team: team.name } : {}),
      ...(merged.notificationTypes.length
        ? { notificationTypes: merged.notificationTypes }
        : {}),
      ...(merged.notifReason ? { notificationReason: merged.notifReason } : {}),
      ...(merged.notifWeight ? { notifWeight: merged.notifWeight } : {}),
      ...(merged.notificationIds?.length ? { notificationIds: merged.notificationIds } : {}),
      // the reader's contract: every key the app reads through linearMeta()
      // must exist here under the same name and type
    } satisfies LinearMeta,
    // the discussion marker makes a new comment refresh the item (and its
    // digest) even when title/snippet are unchanged
    contentHash: contentHash(
      title + snippet + String(ts) + (thread.length ? "|d" + thread[thread.length - 1].ts : ""),
    ),
  };
  return CanonicalItemSchema.parse(item);
}

/** Card for a notification that carries no issue: a pull-request review
 * request, project update, document mention, customer need. Built from the
 * Notification interface fields so these can never be dropped. */
export function buildNotificationItem(
  ctx: AdapterContext,
  n: LinearNotificationNode,
  actor: LinearUserRef | undefined,
  reason: string,
  weight: string,
): CanonicalItem {
  const ts = toMs(n.createdAt);
  const title = (n.title ?? "").trim() || humanizeNotifType(n.type);
  const snippet = (n.subtitle ?? "").trim() || reason;
  const item: CanonicalItem = {
    // Keyed by the NOTIFICATION, not by whatever it points at. A notification's
    // createdAt never moves, so this card can never be reopened by the upsert's
    // newer-ts rule, and it does not need to be: a second review request on the
    // same pull request is a NEW notification with a new id, so it arrives as a
    // new card. (An issue_watch card is keyed by the issue and carries
    // issue.updatedAt, so that one does reopen on new activity.)
    id: `linear:notif:${n.id}`,
    userId: ctx.userId,
    source: "linear",
    kind: "notification",
    title,
    from: {
      // integrations (GitHub PR reviews) deliver these with no user actor, so
      // "Linear" is truthful and beats rendering "?" on the card
      name: actor ? nameOf(actor) : "Linear",
      ...(actor?.email ? { email: actor.email } : {}),
      ...(actor?.id ? { externalId: actor.id } : {}),
    },
    ts,
    firstTs: ts,
    body: { snippet },
    urls: { canonical: n.url || "https://linear.app/inbox", related: [] },
    sourceMeta: {
      notificationTypes: [n.type],
      notificationReason: reason,
      notifWeight: weight,
      notificationIds: [n.id],
    },
    contentHash: contentHash(title + snippet + String(ts)),
  };
  return CanonicalItemSchema.parse(item);
}

/** "pullRequestReviewRequested" -> "Pull request review requested" */
function humanizeNotifType(type: string): string {
  const spaced = (type || "notification").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
