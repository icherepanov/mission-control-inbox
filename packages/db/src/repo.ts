import {
  CanonicalItem,
  CanonicalItemSchema,
  Digest,
  EventPayload,
  EventType,
  RuleSet,
  RuleSetSchema,
  makeEvent,
  DIGEST_V,
} from "@mission-control/core";
import { and, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { Db } from "./client";
import * as t from "./schema";

/* ============================================================
 * Event spine helpers. No component calls another directly;
 * everything flows through the append-only events table.
 * ============================================================ */

export async function publishEvent<T extends EventType>(
  db: Db,
  type: T,
  payload: EventPayload<T>,
): Promise<void> {
  const ev = makeEvent(type, payload);
  await db.insert(t.events).values({
    v: ev.v,
    type: ev.type,
    payload: ev.payload as Record<string, unknown>,
  });
}

/* ============================================================
 * Items
 * ============================================================ */

export function rowToCanonical(row: typeof t.items.$inferSelect): CanonicalItem {
  return CanonicalItemSchema.parse({
    id: row.id,
    userId: row.userId,
    source: row.source,
    kind: row.kind,
    title: row.title,
    from: {
      name: row.fromName,
      email: row.fromEmail ?? undefined,
      externalId: row.fromExternalId ?? undefined,
    },
    participants: row.participants ?? undefined,
    ts: row.ts.getTime(),
    firstTs: row.firstTs?.getTime(),
    body: row.body,
    urls: row.urls,
    sourceMeta: row.sourceMeta,
    contentHash: row.contentHash,
  });
}

function itemRow(item: CanonicalItem) {
  return {
    id: item.id,
    userId: item.userId,
    source: item.source,
    kind: item.kind,
    title: item.title,
    fromName: item.from.name,
    fromEmail: item.from.email ?? null,
    fromExternalId: item.from.externalId ?? null,
    participants: item.participants ?? null,
    ts: new Date(item.ts),
    firstTs: item.firstTs ? new Date(item.firstTs) : null,
    body: item.body,
    urls: item.urls,
    sourceMeta: item.sourceMeta,
    contentHash: item.contentHash,
    updatedAt: new Date(),
  };
}

const UPSERT_CHUNK = 200;

/** Order-insensitive JSON for comparing a value we are about to write against
 * one that has already been through Postgres. jsonb does NOT preserve key
 * order — it stores keys sorted by length then bytes — so a plain
 * JSON.stringify comparison of stored-vs-incoming sourceMeta ALWAYS differs,
 * which would classify every item as changed on every sweep and rewrite the
 * whole table every 5 minutes. Arrays keep their order (it can be meaningful). */
function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
}

/** Upsert a batch of canonical items. New id → item.ingested; changed
 * contentHash → item.updated; unchanged rows are never touched. Batched:
 * one classify SELECT + one multi-row upsert + one events insert per
 * user-group instead of 2-3 round trips per item (sweeps ingest hundreds). */
export async function upsertItems(
  db: Db,
  incoming: CanonicalItem[],
): Promise<{ ingested: number; updated: number }> {
  // validate, then dedupe by (userId, id) keeping the LAST occurrence —
  // a multi-row ON CONFLICT upsert cannot touch the same row twice
  const byKey = new Map<string, CanonicalItem>();
  for (const raw of incoming) {
    const item = CanonicalItemSchema.parse(raw);
    // NUL as the composite-key separator (no email or item id can contain
    // it), written as an ESCAPE so this file stays plain text: a raw byte
    // makes it binary, and grep, ripgrep and git diff silently skip it.
    byKey.set(item.userId + "\u0000" + item.id, item);
  }
  if (!byKey.size) return { ingested: 0, updated: 0 };

  const byUser = new Map<string, CanonicalItem[]>();
  for (const item of byKey.values()) {
    const g = byUser.get(item.userId);
    if (g) g.push(item);
    else byUser.set(item.userId, [item]);
  }

  let ingested = 0;
  let updated = 0;
  for (const [userId, group] of byUser) {
    const existing = await db
      .select({
        id: t.items.id,
        contentHash: t.items.contentHash,
        sourceMeta: t.items.sourceMeta,
      })
      .from(t.items)
      .where(
        and(
          eq(t.items.userId, userId),
          inArray(
            t.items.id,
            group.map((i) => i.id),
          ),
        ),
      );
    const known = new Map(existing.map((r) => [r.id, r]));
    const fresh = group.filter((i) => !known.has(i.id));
    const changed = group.filter((i) => {
      const k = known.get(i.id);
      return !!k && k.contentHash !== i.contentHash;
    });
    // Same content, different sourceMeta. contentHash covers what the USER
    // sees (title/snippet/ts), deliberately not the bookkeeping in sourceMeta.
    // A sweep may change only the set of unread Linear notification ids, and
    // the outbound mark-read on Done needs the current ones, not the ids from
    // the first ingest. These rows refresh WITHOUT an item.updated event, so
    // no pointless LLM re-digest is triggered.
    const metaOnly = group.filter((i) => {
      const k = known.get(i.id);
      return (
        !!k &&
        k.contentHash === i.contentHash &&
        stableJson(k.sourceMeta) !== stableJson(i.sourceMeta)
      );
    });

    const toWrite = [...fresh, ...changed, ...metaOnly];
    for (let i = 0; i < toWrite.length; i += UPSERT_CHUNK) {
      const chunk = toWrite.slice(i, i + UPSERT_CHUNK);
      await db
        .insert(t.items)
        .values(chunk.map(itemRow))
        .onConflictDoUpdate({
          target: [t.items.userId, t.items.id],
          set: {
            source: sql`excluded.source`,
            kind: sql`excluded.kind`,
            title: sql`excluded.title`,
            fromName: sql`excluded.from_name`,
            fromEmail: sql`excluded.from_email`,
            fromExternalId: sql`excluded.from_external_id`,
            participants: sql`excluded.participants`,
            ts: sql`excluded.ts`,
            firstTs: sql`excluded.first_ts`,
            body: sql`excluded.body`,
            urls: sql`excluded.urls`,
            sourceMeta: sql`excluded.source_meta`,
            contentHash: sql`excluded.content_hash`,
            updatedAt: sql`excluded.updated_at`,
            // Reopen on genuinely newer source activity. Without this a card
            // marked Done stays done forever: someone replies to the thread,
            // Gmail marks it unread again, the sweep refreshes the row's body
            // and ts, but with state still 'done' every feed query and the
            // enrichment queue skip it and nobody sees the reply.
            // A strictly newer ts is the test, so a re-poll of unchanged
            // activity (and the metaOnly bucket above, which carries the same
            // ts) never resurrects something the user deliberately closed.
            state: sql`case when excluded.ts > ${t.items.ts} then 'open' else ${t.items.state} end`,
            doneAt: sql`case when excluded.ts > ${t.items.ts} then null else ${t.items.doneAt} end`,
            resolvedExternally: sql`case when excluded.ts > ${t.items.ts} then false else ${t.items.resolvedExternally} end`,
            // snoozedUntil is deliberately untouched: a card the user parked
            // until tomorrow stays parked even when the thread moves.
          },
        });
    }

    const events = [
      ...fresh.map((item) => makeEvent("item.ingested", { item })),
      ...changed.map((item) =>
        makeEvent("item.updated", {
          itemId: item.id,
          patch: { contentHash: item.contentHash, ts: item.ts },
        }),
      ),
    ];
    for (let i = 0; i < events.length; i += UPSERT_CHUNK) {
      const chunk = events.slice(i, i + UPSERT_CHUNK);
      await db.insert(t.events).values(
        chunk.map((ev) => ({
          v: ev.v,
          type: ev.type,
          payload: ev.payload as Record<string, unknown>,
        })),
      );
    }
    ingested += fresh.length;
    updated += changed.length;
  }
  return { ingested, updated };
}

export interface FeedItem {
  item: CanonicalItem;
  digest: Digest | null;
  /** the contentHash the stored digest was written for; !== item.contentHash
   * means the brief is stale and a digest is pending */
  digestHash: string | null;
  state: string;
  snoozedUntil: number | null;
  doneAt: number | null;
  wokeFromWaiting: boolean;
}

/** How long a just-dismissed row stays in the feed, so the immediate refetch
 * doesn't race the client's own optimistic removal. */
const DONE_GRACE_MS = 6 * 36e5;

/** Everything the client stage needs; scoring happens in the caller
 * (web API) via the Policy port so replay/rescoring stays possible. */
export async function listFeed(db: Db, userId: string): Promise<FeedItem[]> {
  // The 500-row budget must be spent on LIVE cards. Unscoped, done rows keep
  // their source ts and occupy slots in the ts-ordered window for good, and
  // since nothing prunes the table, an open triage issue from three weeks ago
  // would fall off the end and vanish from the feed while still being open.
  // Every client filter discards done rows anyway (Stage.tsx), so this also
  // shrinks what the 60s refetch ships.
  const rows = await db
    .select()
    .from(t.items)
    .where(
      and(
        eq(t.items.userId, userId),
        or(eq(t.items.state, "open"), gt(t.items.doneAt, new Date(Date.now() - DONE_GRACE_MS))),
      ),
    )
    .orderBy(desc(t.items.ts))
    .limit(500);
  const now = Date.now();
  return rows.map((row) => ({
    item: rowToCanonical(row),
    digest: row.digest ?? null,
    digestHash: row.digestHash ?? null,
    state: row.state,
    snoozedUntil: row.snoozedUntil?.getTime() ?? null,
    doneAt: row.doneAt?.getTime() ?? null,
    wokeFromWaiting: !!row.snoozedUntil && row.snoozedUntil.getTime() <= now,
  }));
}

/** Open items, freshest first. The judge looks at everything that is still
 * live, not only what is missing a brief: the automated pile it decides on
 * never earns a brief at all. */
export async function listOpenItems(db: Db, userId: string, limit = 200) {
  const rows = await db
    .select()
    .from(t.items)
    .where(and(eq(t.items.userId, userId), eq(t.items.state, "open")))
    .orderBy(desc(t.items.ts))
    .limit(limit);
  return rows.map((row) => ({
    item: rowToCanonical(row),
    digest: row.digest ?? null,
    digestCurrent: row.digestHash === row.contentHash,
  }));
}

/** Items whose digest is stale (contentHash != digestHash), open, freshest first. */
export async function listPendingEnrichment(db: Db, userId: string, limit = 30) {
  const rows = await db
    .select()
    .from(t.items)
    .where(
      and(
        eq(t.items.userId, userId),
        eq(t.items.state, "open"),
        or(
          isNull(t.items.digestHash),
          sql`${t.items.digestHash} <> ${t.items.contentHash}`,
          /* a brief without the one-line headline, or without the facts the
           * card shows under it: re-read once. The validator always writes
           * both, so this cannot loop. */
          sql`${t.items.digest} is not null and (${t.items.digest}->>'line' is null or ${t.items.digest}->'facts' is null)`,
          /* a card briefed under older rules (DIGEST_V), messages included:
           * once more */
          sql`${t.items.digest} is not null and coalesce((${t.items.digest}->>'v')::int, 1) < ${DIGEST_V}`,
        ),
      ),
    )
    .orderBy(desc(t.items.ts))
    .limit(limit);
  return rows.map((row) => rowToCanonical(row));
}

export async function saveDigest(
  db: Db,
  userId: string,
  itemId: string,
  contentHash: string,
  digest: Digest,
): Promise<void> {
  await db
    .update(t.items)
    .set({ digest, digestHash: contentHash, updatedAt: new Date() })
    .where(and(eq(t.items.userId, userId), eq(t.items.id, itemId)));
  await publishEvent(db, "item.enriched", { itemId, digest });
}

/* ============================================================
 * Decisions. The principle: every decision is memory.
 * ============================================================ */

export interface ApplyDecisionInput {
  userId: string;
  itemId: string;
  action: "done" | "wait" | "irrelevant" | "open" | "undo" | "external";
  meta?: Record<string, unknown>;
}

export async function applyDecision(db: Db, input: ApplyDecisionInput) {
  const meta = input.meta ?? {};
  await db.insert(t.decisions).values({
    userId: input.userId,
    itemId: input.itemId,
    action: input.action,
    meta,
  });
  await publishEvent(db, "decision.made", {
    itemId: input.itemId,
    action: input.action,
    meta,
  });

  if (input.action === "done") {
    await db
      .update(t.items)
      .set({ state: "done", doneAt: new Date(), snoozedUntil: null })
      .where(and(eq(t.items.userId, input.userId), eq(t.items.id, input.itemId)));
  } else if (input.action === "wait") {
    const wake = Number(meta.wakeAt ?? 0);
    await db
      .update(t.items)
      .set({ snoozedUntil: wake ? new Date(wake) : null })
      .where(and(eq(t.items.userId, input.userId), eq(t.items.id, input.itemId)));
  } else if (input.action === "irrelevant") {
    await db
      .update(t.items)
      .set({ state: "done", doneAt: new Date(), snoozedUntil: null })
      .where(and(eq(t.items.userId, input.userId), eq(t.items.id, input.itemId)));
    const mk = String(meta.muteKey ?? "");
    if (mk) {
      await db
        .insert(t.mutes)
        .values({ userId: input.userId, muteKey: mk, count: 1 })
        .onConflictDoUpdate({
          target: [t.mutes.userId, t.mutes.muteKey],
          set: { count: sql`${t.mutes.count} + 1`, updatedAt: new Date() },
        });
    }
  } else if (input.action === "undo") {
    // meta.undoAction tells us what to revert
    const undoAction = String(meta.undoAction ?? "");
    if (undoAction === "done" || undoAction === "irrelevant") {
      await db
        .update(t.items)
        .set({ state: "open", doneAt: null })
        .where(and(eq(t.items.userId, input.userId), eq(t.items.id, input.itemId)));
      if (undoAction === "irrelevant") {
        const mk = String(meta.muteKey ?? "");
        if (mk) {
          await db
            .update(t.mutes)
            .set({ count: sql`GREATEST(${t.mutes.count} - 1, 0)` })
            .where(and(eq(t.mutes.userId, input.userId), eq(t.mutes.muteKey, mk)));
        }
      }
    } else if (undoAction === "wait") {
      await db
        .update(t.items)
        .set({ snoozedUntil: null })
        // scoped like every sibling branch: two people can hold the same
        // external item (same Linear issue, same Slack thread), and an id-only
        // match cleared the other person's snooze
        .where(and(eq(t.items.userId, input.userId), eq(t.items.id, input.itemId)));
    }
  } else if (input.action === "external") {
    await db
      .update(t.items)
      .set({
        state: "done",
        doneAt: new Date(),
        resolvedExternally: true,
        snoozedUntil: null,
      })
      .where(and(eq(t.items.userId, input.userId), eq(t.items.id, input.itemId)));
    await publishEvent(db, "item.resolved_externally", {
      itemId: input.itemId,
      evidence: String(meta.evidence ?? "self-activity"),
    });
  }
}

export async function getMutes(db: Db, userId: string): Promise<Record<string, number>> {
  const rows = await db.select().from(t.mutes).where(eq(t.mutes.userId, userId));
  return Object.fromEntries(rows.map((r) => [r.muteKey, r.count]));
}

/* ============================================================
 * Rules (versioned RuleSet; full history kept)
 * ============================================================ */

export async function getActiveRuleSet(
  db: Db,
  fallback: RuleSet,
  userId?: string,
): Promise<RuleSet> {
  const scope = userId
    ? or(eq(t.rules.userId, userId), isNull(t.rules.userId))
    : isNull(t.rules.userId);
  const rows = await db
    .select()
    .from(t.rules)
    .where(and(eq(t.rules.status, "active"), scope))
    // a user's own active ruleset beats a legacy org-global one
    .orderBy(sql`${t.rules.userId} IS NULL`, desc(t.rules.version))
    .limit(1);
  if (!rows.length) return fallback;
  const parsed = RuleSetSchema.safeParse(rows[0].ruleset);
  return parsed.success ? parsed.data : fallback;
}

export async function saveRuleSet(
  db: Db,
  ruleset: RuleSet,
  approvedBy: string,
  userId?: string,
): Promise<number> {
  const uid = userId ?? approvedBy;
  const scope = or(eq(t.rules.userId, uid), isNull(t.rules.userId));
  // read-max-then-insert is a race: two concurrent saves both read the same
  // max and both write that version, leaving two rows marked active. One
  // transaction plus a per-user advisory lock makes the whole read-modify-write
  // atomic. (An advisory lock, not SELECT … FOR UPDATE, which locks nothing
  // when the user has no rows yet.)
  const version = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${uid}))`);
    const current = await tx
      .select({ version: t.rules.version })
      .from(t.rules)
      .where(scope)
      .orderBy(desc(t.rules.version))
      .limit(1);
    const next = (current[0]?.version ?? 0) + 1;
    await tx
      .update(t.rules)
      .set({ status: "superseded" })
      // the caller's OWN rows only. `scope` also matches the legacy org-global
      // row (user_id NULL), so superseding through it would deactivate the
      // ruleset every teammate without their own one falls back to.
      .where(and(eq(t.rules.status, "active"), eq(t.rules.userId, uid)));
    await tx.insert(t.rules).values({
      userId: uid,
      version: next,
      status: "active",
      ruleset: { ...ruleset, version: next },
      approvedBy,
    });
    return next;
  });
  await publishEvent(db, "rule.updated", {
    ruleId: version,
    version,
    diff: null,
    approvedBy,
  });
  return version;
}

/* ============================================================
 * Cursors (per-adapter sync state)
 * ============================================================ */

export async function getCursor(
  db: Db,
  userId: string,
  adapterId: string,
): Promise<string | null> {
  const rows = await db
    .select()
    .from(t.cursors)
    .where(and(eq(t.cursors.userId, userId), eq(t.cursors.adapterId, adapterId)))
    .limit(1);
  return rows[0]?.cursor ?? null;
}

export async function saveCursor(db: Db, userId: string, adapterId: string, cursor: string) {
  await db
    .insert(t.cursors)
    .values({ userId, adapterId, cursor, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [t.cursors.userId, t.cursors.adapterId],
      set: { cursor, updatedAt: new Date() },
    });
}

/* ============================================================
 * Audit + export
 * ============================================================ */

export async function audit(
  db: Db,
  userId: string,
  what: string,
  detail: Record<string, unknown> = {},
  actionId?: number,
) {
  await db.insert(t.auditLog).values({ userId, what, detail, actionId });
}

export async function exportAll(db: Db, userId: string) {
  const [itemRows, decisionRows, ruleRows] = await Promise.all([
    db.select().from(t.items).where(eq(t.items.userId, userId)),
    db.select().from(t.decisions).where(eq(t.decisions.userId, userId)),
    // the caller's own rulesets + legacy org-global rows (schema.ts: null =
    // shared by everyone). Unscoped, this would ship every teammate's VIP list
    // and the learning pass's evidence to whoever calls /api/export.
    db
      .select()
      .from(t.rules)
      .where(or(eq(t.rules.userId, userId), isNull(t.rules.userId))),
  ]);
  return { items: itemRows, decisions: decisionRows, rules: ruleRows };
}

