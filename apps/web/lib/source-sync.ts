import { audit, getDb, schema } from "@mission-control/db";
import { and, eq } from "drizzle-orm";
import { loadCredentials, sourceStatus, userAdapterContext } from "./services";

/** Outbound half of two-way sync: handling a card here marks it read in
 * the source too — Linear inbox notifications, Gmail thread. Best-effort:
 * a source hiccup never blocks the decision itself. */
export async function syncReadToSource(
  db: ReturnType<typeof getDb>,
  userId: string,
  itemId: string,
  action: "done" | "irrelevant" | "wait" | "undo",
  meta: Record<string, unknown> = {},
): Promise<void> {
  const rows = await db
    .select({
      source: schema.items.source,
      sourceMeta: schema.items.sourceMeta,
      ts: schema.items.ts,
      body: schema.items.body,
    })
    .from(schema.items)
    .where(and(eq(schema.items.userId, userId), eq(schema.items.id, itemId)))
    .limit(1);
  if (!rows.length) return;
  const { source, sourceMeta, ts, body } = rows[0];

  const creds = await loadCredentials(db, userId);
  const status = sourceStatus(creds);

  if (source === "linear" && status.linear) {
    const ids = Array.isArray(sourceMeta.notificationIds)
      ? (sourceMeta.notificationIds as string[])
      : [];
    if (!ids.length) return;
    const linear = await import("@mission-control/adapter-linear");
    const ctx = await userAdapterContext(db, userId, creds);
    /* The Linear inbox mirrors what happens here, in Linear's own terms:
     *   Done / Not relevant → archive (Linear's Done; read alone left the
     *     notification sitting in the inbox list forever)
     *   Wait → snooze there until the same wake time
     *   Undo → unarchive and unsnooze, so an accidental Done is fully undone */
    if (action === "wait") {
      const wake = Number(meta.wakeAt ?? 0);
      const res = await linear.snoozeNotifications(ctx, ids, wake);
      if (res.snoozed) {
        await audit(db, userId, "linear.notifications_snoozed", { itemId, snoozed: res.snoozed, until: wake });
      }
    } else if (action === "undo") {
      const res = await linear.restoreNotifications(ctx, ids);
      if (res.restored) {
        await audit(db, userId, "linear.notifications_restored", { itemId, restored: res.restored });
      }
    } else {
      const res = await linear.archiveNotifications(ctx, ids);
      if (res.archived || res.readOnly) {
        await audit(db, userId, "linear.notifications_archived", {
          itemId,
          archived: res.archived,
          ...(res.readOnly ? { readOnly: res.readOnly } : {}),
        });
      }
    }
  } else if (action === "wait" || action === "undo") {
    // only Linear has a snooze/undo counterpart worth mirroring
    return;
  } else if (source === "gmail" && status.gmail) {
    const { markThreadRead } = await import("@mission-control/adapter-gmail");
    const res = await markThreadRead(await userAdapterContext(db, userId, creds), itemId.replace(/^gmail:/, ""));
    if (res.ok) {
      await audit(db, userId, "gmail.thread_read", { itemId });
    }
    // needsReconnect (missing gmail.modify scope) is expected until the
    // owner re-consents — stay silent, the decision itself succeeded
  } else if (source === "slack" && status.slack) {
    const { markConversationRead, parseSlackItemId } = await import(
      "@mission-control/adapter-slack"
    );
    const target = parseSlackItemId(itemId);
    /* The NEWEST message on the card, which is not items.ts: grouping sets that
     * to the last NON-OWNER message, so anything the owner said afterwards (in
     * Slack, or through this app's own reply) sits past the mark and stays lit
     * up unread. Read the transcript's tail and take whichever is later. */
    const transcript = (body as { transcript?: { ts?: unknown }[] } | null)?.transcript ?? [];
    const newestOnCard = transcript.reduce<number>(
      (max, m) => (typeof m?.ts === "number" && m.ts > max ? m.ts : max),
      ts.getTime(),
    );
    const tsMs = newestOnCard;
    if (target && tsMs) {
      const res = await markConversationRead(
        await userAdapterContext(db, userId, creds),
        target.channel,
        tsMs,
      );
      if (res.ok) {
        await audit(db, userId, "slack.conversation_read", { itemId });
      }
      // missing_scope is expected until the workspace app is reinstalled
      // with the conversation write scopes — fail soft
    }
  }
}

