import type { SourceAdapter } from "@mission-control/core";
import type { Db } from "./client";
import { drainClosedCards, type InboxWhere } from "./inbox-drain";
import { reconcileExternalReads, reopenUnroutedTriage, resolveHandledExternally } from "./reconcile";
import { audit, getCursor, saveCursor, upsertItems } from "./repo";

export interface SweepResult {
  adapterId: string;
  ingested: number;
  updated: number;
  /** notifications the adapter auto-dismissed (marked read) in the source */
  dismissed?: number;
  /** open cards auto-resolved because they were handled in the source
   * (read in Gmail/Slack, notification read or issue routed in Linear) */
  resolved?: number;
  /** Done triage cards brought back because their ticket still sits in the
   * triage status a day later — Done is not routing */
  reopened?: number;
  /** source-inbox accounting: every unread notification either surfaced as a
   * card or was cleaned in the source. `stranded` must be 0. */
  inbox?: {
    unread: number;
    surfaced: number;
    cleaned: number;
    snoozed: number;
    stranded: number;
    managed?: boolean;
    /** tickets in the triage lane (Linear) */
    triage?: number;
    /** notifications cleared at the source because their card was already closed here */
    drained?: number;
    /** where the unread notifications sit (see InboxWhere) */
    where?: InboxWhere;
  };
  /** non-fatal degradations the adapter reported (PollResult.warnings) */
  warnings?: string[];
  error?: string;
}

export async function sweepSource(
  db: Db,
  adapter: SourceAdapter,
  userId: string,
): Promise<SweepResult> {
  try {
    const cursor = await getCursor(db, userId, adapter.id);
    const poll = await adapter.poll(cursor);
    const res = await upsertItems(db, poll.items);
    if (poll.cursor) await saveCursor(db, userId, adapter.id, poll.cursor);

    // Every read-mark the adapter wrote on its own is on the record: source,
    // the notification, and the rule that fired. A person who finds something
    // cleared can see exactly why, instead of discovering it weeks later.
    for (const c of poll.cleared ?? []) {
      try {
        await audit(db, userId, `${adapter.id}.auto_read`, {
          source: adapter.id,
          notificationId: c.id,
          rule: c.rule,
          ...(c.ref ? { ref: c.ref } : {}),
        });
      } catch (e) {
        // the read-mark already happened; a lost audit row must not turn an
        // ingested sweep into a reported failure
        console.warn(`[${adapter.id}] audit failed:`, e instanceof Error ? e.message : e);
      }
    }

    let resolved = await reconcileExternalReads(db, userId, adapter.id, poll);
    resolved += await resolveHandledExternally(db, userId, adapter);
    const reopened = await reopenUnroutedTriage(db, userId, adapter.id, poll.items);
    const { drained, where } = await drainClosedCards(db, userId, adapter, poll);
    return {
      adapterId: adapter.id,
      ...res,
      ...(poll.dismissed ? { dismissed: poll.dismissed } : {}),
      ...(resolved ? { resolved } : {}),
      ...(reopened ? { reopened } : {}),
      ...(poll.inbox ? { inbox: { ...poll.inbox, ...(drained ? { drained } : {}), ...(where ? { where } : {}) } } : {}),
      ...(poll.warnings?.length ? { warnings: poll.warnings } : {}),
    };
  } catch (e) {
    return {
      adapterId: adapter.id,
      ingested: 0,
      updated: 0,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
