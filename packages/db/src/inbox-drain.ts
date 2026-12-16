import type { SourceAdapter } from "@mission-control/core";
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "./client";
import { audit } from "./repo";
import * as t from "./schema";

/** Where the unread source notifications sit, for the log: behind an OPEN
 * card (on Wait or not), behind a closed card and drained, behind a card
 * closed BEFORE they arrived that did not reopen ("stuck"), or behind no card
 * at all. Without the counts, unread left at the source has no explanation. */
export interface InboxWhere {
  open: number;
  openWaiting: number;
  drained: number;
  stuck: number;
  noCard: number;
}

/**
 * The source inbox must hold exactly what is still open here. Done archives a
 * card's notifications, but a card closes by other roads too (routed in the
 * source, groomed out of triage, read there, cleared by a rule), and those
 * leave the notification unread in Linear. So every sweep: a notification that
 * is unread at the source, behind a card that is closed here, and not newer
 * than the moment that card closed, is cleared at the source. A NEWER one is
 * new activity: the upsert reopens its card instead, and nothing is cleared.
 */
export async function drainClosedCards(
  db: Db,
  userId: string,
  adapter: SourceAdapter,
  poll: { items: { id: string; sourceMeta: Record<string, unknown> }[]; inboxUnread?: { id: string; createdAt: number }[] },
): Promise<{ drained: number; where?: InboxWhere }> {
  if (!adapter.drainInbox || !poll.inboxUnread?.length) return { drained: 0 };
  const createdAt = new Map(poll.inboxUnread.map((n) => [n.id, n.createdAt]));
  const behind = new Map<string, string[]>();
  for (const it of poll.items) {
    const ids = (Array.isArray(it.sourceMeta.notificationIds) ? (it.sourceMeta.notificationIds as unknown[]) : [])
      .filter((x): x is string => typeof x === "string" && createdAt.has(x));
    const own = it.id.startsWith(`${adapter.id}:notif:`) ? it.id.slice(`${adapter.id}:notif:`.length) : null;
    if (own && createdAt.has(own) && !ids.includes(own)) ids.push(own);
    if (ids.length) behind.set(it.id, ids);
  }
  const where: InboxWhere = { open: 0, openWaiting: 0, drained: 0, stuck: 0, noCard: 0 };
  const covered = new Set([...behind.values()].flat());
  where.noCard = poll.inboxUnread.filter((n) => !covered.has(n.id)).length;
  if (!behind.size) return { drained: 0, where };
  const rows = await db
    .select({ id: t.items.id, state: t.items.state, doneAt: t.items.doneAt, snoozedUntil: t.items.snoozedUntil })
    .from(t.items)
    .where(and(eq(t.items.userId, userId), inArray(t.items.id, [...behind.keys()])));
  const now = Date.now();
  const seen = new Set(rows.map((r) => r.id));
  for (const [id, ids] of behind) if (!seen.has(id)) where.noCard += ids.length;
  const clear: string[] = [];
  const perItem: { itemId: string; ids: string[] }[] = [];
  for (const r of rows) {
    const ids = behind.get(r.id) ?? [];
    if (r.state !== "done") {
      if (r.snoozedUntil && r.snoozedUntil.getTime() > now) where.openWaiting += ids.length;
      else where.open += ids.length;
      continue;
    }
    const closed = r.doneAt?.getTime() ?? now;
    const before = ids.filter((id) => (createdAt.get(id) ?? Infinity) <= closed);
    where.stuck += ids.length - before.length;
    if (before.length) {
      clear.push(...before);
      perItem.push({ itemId: r.id, ids: before });
    }
  }
  if (!clear.length) return { drained: 0, where };
  let n: number;
  try {
    n = await adapter.drainInbox(clear);
  } catch (e) {
    console.warn(`[${adapter.id}] drain failed:`, e instanceof Error ? e.message : e);
    return { drained: 0, where };
  }
  where.drained = n;
  for (const p of perItem) {
    await audit(db, userId, `${adapter.id}.inbox_drained`, { source: adapter.id, itemId: p.itemId, notificationIds: p.ids }).catch(() => {});
  }
  return { drained: n, where };
}
