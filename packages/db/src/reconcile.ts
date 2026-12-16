import type { SourceAdapter } from "@mission-control/core";
import { and, desc, eq, gte, inArray, lt } from "drizzle-orm";
import type { Db } from "./client";
import { applyDecision, audit } from "./repo";
import * as t from "./schema";

/** Don't reconcile items ingested in the last few minutes — avoids racing
 * an in-flight ingest against a slightly stale source snapshot. */
const RECONCILE_MIN_AGE_MS = 10 * 60 * 1000;

/** What a reconcile close says; reopenUnroutedTriage looks for it to undo a
 * close the lane had no grounds for. */
const reconcileEvidence = (adapterId: string) => `handled in ${adapterId} (no longer pending there)`;

/** External-read reconciliation: close open cards whose underlying item was
 * handled in the source system. These closes are a training signal too. */
export async function reconcileExternalReads(
  db: Db,
  userId: string,
  adapterId: string,
  poll: {
    reconcile?: { kinds: string[]; presentIds: string[]; notBefore?: number };
    readMarks?: { channel: string; lastReadTs: number }[];
  },
): Promise<number> {
  let resolved = 0;
  const cutoff = new Date(Date.now() - RECONCILE_MIN_AGE_MS);

  if (poll.reconcile && poll.reconcile.kinds.length) {
    const present = new Set(poll.reconcile.presentIds);
    const notBefore = poll.reconcile.notBefore;
    const open = await db
      .select({ id: t.items.id, userId: t.items.userId })
      .from(t.items)
      .where(
        and(
          eq(t.items.userId, userId),
          eq(t.items.source, adapterId),
          eq(t.items.state, "open"),
          inArray(t.items.kind, poll.reconcile.kinds),
          lt(t.items.createdAt, cutoff),
          // outside the adapter's scan window its absence proves nothing
          ...(notBefore !== undefined ? [gte(t.items.ts, new Date(notBefore))] : []),
        ),
      );
    for (const row of open) {
      if (present.has(row.id)) continue;
      await applyDecision(db, {
        userId: row.userId,
        itemId: row.id,
        action: "external",
        meta: { evidence: reconcileEvidence(adapterId) },
      });
      resolved++;
    }
  }

  if (poll.readMarks?.length) {
    const marks = new Map(poll.readMarks.map((m) => [m.channel, m.lastReadTs]));
    const open = await db
      .select({
        id: t.items.id,
        userId: t.items.userId,
        ts: t.items.ts,
        snoozedUntil: t.items.snoozedUntil,
      })
      .from(t.items)
      .where(
        and(
          eq(t.items.userId, userId),
          eq(t.items.source, adapterId),
          eq(t.items.state, "open"),
          lt(t.items.createdAt, cutoff),
        ),
      );
    const now = Date.now();
    for (const row of open) {
      // item ids: "slack:<channelId>|<root...>". A channel cursor covers only
      // top-level messages — a DM window ("chan:<ts>"). Threads and channel
      // mentions are judged by checkHandled, which reads the thread's own
      // cursor: by the channel's, every thread in a busy channel read as seen.
      const [channel, root] = row.id.replace(/^slack:/, "").split("|");
      if (!root?.startsWith("chan:")) continue;
      // a card on Wait was looked at on purpose; reading it is not handling it
      if (row.snoozedUntil && row.snoozedUntil.getTime() > now) continue;
      const lastRead = marks.get(channel);
      if (lastRead !== undefined && row.ts.getTime() <= lastRead) {
        await applyDecision(db, {
          userId: row.userId,
          itemId: row.id,
          action: "external",
          meta: { evidence: "conversation read in Slack" },
        });
        resolved++;
      }
    }
  }

  return resolved;
}

/** How long a Done triage card stays down while its ticket still sits in
 * Triage. One day: long enough that dismissing noise sticks for the working
 * day, short enough that an unrouted ticket cannot vanish for good. */
const TRIAGE_DONE_GRACE_MS = 24 * 3600 * 1000;

/**
 * A TRIAGE card exists because the ticket needs routing. Done on it means
 * "dealt with", but the ticket itself is the arbiter. The reopen-on-activity
 * rule only fires on NEW activity, and an unrouted ticket is precisely the one
 * that stays silent, so it would sit in Triage with no card. A card whose
 * ticket is STILL in triage status a day after Done comes back.
 *
 * Only ids delivered by THIS sweep count as evidence — a ticket deleted or
 * canceled in Linear stops being delivered, and its stale stored statusType
 * must not resurrect a card for a dead ticket.
 */
export async function reopenUnroutedTriage(
  db: Db,
  userId: string,
  adapterId: string,
  items: { id: string; kind: string; sourceMeta: Record<string, unknown> }[],
): Promise<number> {
  if (adapterId !== "linear") return 0;
  const stillTriage = items
    .filter((i) => i.kind === "issue_triage" && i.sourceMeta.statusType === "triage")
    .map((i) => i.id);
  if (!stillTriage.length) return 0;
  const cutoff = new Date(Date.now() - TRIAGE_DONE_GRACE_MS);
  const rows = await db
    .select({ id: t.items.id })
    .from(t.items)
    .where(
      and(
        eq(t.items.userId, userId),
        eq(t.items.source, "linear"),
        eq(t.items.state, "done"),
        eq(t.items.resolvedExternally, false),
        inArray(t.items.id, stillTriage),
        lt(t.items.doneAt, cutoff),
      ),
    );
  for (const row of rows) {
    await db
      .update(t.items)
      .set({ state: "open", doneAt: null })
      .where(and(eq(t.items.userId, userId), eq(t.items.id, row.id)));
  }
  return rows.length + (await reopenFalseReconciles(db, userId, adapterId, stillTriage));
}

/* A card the triage reconcile closed as "no longer pending there" whose
 * ticket this sweep still delivers in Triage: the close had no grounds. It
 * happens when the lane's team lookup finds nothing (a renamed team), so every
 * triage ticket without a notification reads as routed. No grace: the owner
 * never closed these. Only that close is undone; the owner's own closes stay. */
async function reopenFalseReconciles(db: Db, userId: string, adapterId: string, stillTriage: string[]): Promise<number> {
  const closed = await db
    .select({ id: t.items.id })
    .from(t.items)
    .where(
      and(
        eq(t.items.userId, userId),
        eq(t.items.source, adapterId),
        eq(t.items.state, "done"),
        eq(t.items.resolvedExternally, true),
        inArray(t.items.id, stillTriage),
      ),
    );
  let reopened = 0;
  for (const row of closed) {
    const [last] = await db
      .select({ action: t.decisions.action, meta: t.decisions.meta })
      .from(t.decisions)
      .where(and(eq(t.decisions.userId, userId), eq(t.decisions.itemId, row.id)))
      .orderBy(desc(t.decisions.createdAt))
      .limit(1);
    if (last?.action !== "external" || last.meta?.evidence !== reconcileEvidence(adapterId)) continue;
    await db
      .update(t.items)
      .set({ state: "open", doneAt: null, resolvedExternally: false })
      .where(and(eq(t.items.userId, userId), eq(t.items.id, row.id)));
    reopened++;
  }
  return reopened;
}

/** How many open cards one sweep offers the adapter's checkHandled. Oldest
 * first: the cards most likely to have been dealt with at the source long ago. */
const CHECK_HANDLED_BATCH = 150;

/**
 * The universal half of inbound read-sync: hand the adapter this user's open
 * cards for its source and resolve whatever the source says was handled there.
 * A poll's own reconcile/readMarks only see what that sweep touched; this sees
 * every card, so "read it in Slack/Linear last week" still clears it here.
 */
export async function resolveHandledExternally(
  db: Db,
  userId: string,
  adapter: SourceAdapter,
): Promise<number> {
  if (!adapter.checkHandled) return 0;
  const cutoff = new Date(Date.now() - RECONCILE_MIN_AGE_MS);
  const rows = await db
    .select({
      id: t.items.id,
      kind: t.items.kind,
      ts: t.items.ts,
      createdAt: t.items.createdAt,
      snoozedUntil: t.items.snoozedUntil,
      sourceMeta: t.items.sourceMeta,
    })
    .from(t.items)
    .where(
      and(
        eq(t.items.userId, userId),
        eq(t.items.source, adapter.id),
        eq(t.items.state, "open"),
        lt(t.items.createdAt, cutoff),
      ),
    )
    .orderBy(t.items.ts)
    .limit(CHECK_HANDLED_BATCH);
  if (!rows.length) return 0;
  let handled: { id: string; evidence: string }[];
  try {
    handled = await adapter.checkHandled(
      rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        ts: r.ts.getTime(),
        createdAt: r.createdAt.getTime(),
        snoozedUntil: r.snoozedUntil?.getTime() ?? null,
        sourceMeta: r.sourceMeta ?? {},
      })),
    );
  } catch (e) {
    console.warn(`[${adapter.id}] checkHandled failed:`, e instanceof Error ? e.message : e);
    return 0;
  }
  const known = new Set(rows.map((r) => r.id));
  let n = 0;
  for (const h of handled) {
    if (!known.has(h.id)) continue; // an adapter may only resolve what it was asked about
    try {
      await applyDecision(db, {
        userId,
        itemId: h.id,
        action: "external",
        meta: { evidence: h.evidence },
      });
      await audit(db, userId, `${adapter.id}.handled_externally`, {
        source: adapter.id,
        itemId: h.id,
        evidence: h.evidence,
      });
      n++;
    } catch (e) {
      // per card: the rest still resolve, and the sweep (which already
      // ingested) is not reported as a source failure over one bad row
      console.warn(`[${adapter.id}] resolve ${h.id} failed:`, e instanceof Error ? e.message : e);
    }
  }
  return n;
}
