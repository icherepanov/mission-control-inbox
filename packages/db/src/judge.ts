/* ============================================================
 * Judge signal storage.
 *
 * In app_settings, keyed `judge:<user>:<itemId>`, deliberately NOT
 * a column on items: the signals are optional and disposable, and
 * need no migration this way. It is also not sourceMeta: a sweep
 * rewrites that wholesale from the adapter's payload, so signals
 * parked there would be wiped and re-bought on a loop.
 *
 * Reads are one prefix query per user, writes one multi-row
 * upsert per pass, and the set is pruned to the open items on
 * every pass so the table cannot grow with the inbox.
 * ============================================================ */

import type { JudgeMode } from "@mission-control/config";
import type { JudgeSignals } from "@mission-control/core";
import { inArray, like, sql } from "drizzle-orm";
import type { Db } from "./client";
import { AI_ROUTING_KEY, aiRoutingKeyFor, likePrefix } from "./connections";
import * as t from "./schema";

const PREFIX = "judge:";

export function judgePrefix(userId: string): string {
  return `${PREFIX}${userId.toLowerCase()}:`;
}

export function judgeKey(userId: string, itemId: string): string {
  return `${judgePrefix(userId)}${itemId}`;
}

/** Every stored answer set for this person, by item id. */
export async function loadJudgeSignals(
  db: Db,
  userId: string,
): Promise<Map<string, JudgeSignals>> {
  const prefix = judgePrefix(userId);
  const rows = await db
    .select()
    .from(t.appSettings)
    .where(like(t.appSettings.key, likePrefix(prefix)));
  const out = new Map<string, JudgeSignals>();
  for (const row of rows) {
    const id = row.key.slice(prefix.length);
    if (!id) continue;
    const v = row.value as Partial<JudgeSignals> | null;
    // a row written by an older shape is not a signal set — ignore it rather
    // than letting a missing field meet a threshold as `undefined`
    if (
      !v ||
      typeof v.hash !== "string" ||
      typeof v.needsOwner !== "number" ||
      typeof v.nothingPending !== "number" ||
      typeof v.routine !== "number" ||
      typeof v.sensitive !== "number" ||
      typeof v.u !== "number" ||
      typeof v.uConf !== "number"
    ) {
      continue;
    }
    out.set(id, v as JudgeSignals);
  }
  return out;
}

/** One upsert for the whole pass. Sixty setSetting calls would be sixty
 * round trips over a serverless connection — more time than the judge
 * call they are recording. */
export async function saveJudgeSignals(
  db: Db,
  userId: string,
  signals: Map<string, JudgeSignals>,
): Promise<number> {
  if (!signals.size) return 0;
  const values = [...signals].map(([itemId, s]) => ({
    key: judgeKey(userId, itemId),
    value: s as unknown as Record<string, unknown>,
    updatedAt: new Date(),
  }));
  const CHUNK = 200;
  for (let i = 0; i < values.length; i += CHUNK) {
    await db
      .insert(t.appSettings)
      .values(values.slice(i, i + CHUNK))
      .onConflictDoUpdate({
        target: t.appSettings.key,
        set: { value: sql`excluded.value`, updatedAt: sql`excluded.updated_at` },
      });
  }
  return values.length;
}

/** Drop answer sets for items that are no longer open. Bounded per call:
 * the point is that the table stays small, not that it is exact. */
export async function pruneJudgeSignals(
  db: Db,
  userId: string,
  keep: ReadonlySet<string>,
  stored?: Map<string, JudgeSignals>,
): Promise<number> {
  const known = stored ?? (await loadJudgeSignals(db, userId));
  const stale = [...known.keys()].filter((id) => !keep.has(id)).slice(0, 500);
  if (!stale.length) return 0;
  await db.delete(t.appSettings).where(
    inArray(
      t.appSettings.key,
      stale.map((id) => judgeKey(userId, id)),
    ),
  );
  return stale.length;
}

/**
 * The signals the POLICY is allowed to see.
 *
 * Off and shadow both resolve to nothing here: in shadow the pass still
 * runs and every answer is recorded for comparison, but no band moves and
 * no email is cleared on a threshold that has not been calibrated against
 * this inbox yet. One gate, at the one place the rules read from.
 */
export async function loadAppliedJudgeSignals(
  db: Db,
  userId: string,
  mode?: JudgeMode,
): Promise<Map<string, JudgeSignals>> {
  const active = mode ?? (await resolveJudgeMode(db, userId));
  if (active !== "on") return new Map();
  return loadJudgeSignals(db, userId);
}

/** Just the mode, in one query — the feed asks on every poll. */
export async function resolveJudgeMode(db: Db, userId: string): Promise<JudgeMode> {
  const mineKey = aiRoutingKeyFor(userId);
  const rows = await db
    .select()
    .from(t.appSettings)
    .where(inArray(t.appSettings.key, [mineKey, AI_ROUTING_KEY]));
  const byKey = new Map(rows.map((r) => [r.key, r.value as { judge?: { mode?: string } }]));
  const raw = (byKey.get(mineKey) ?? byKey.get(AI_ROUTING_KEY))?.judge?.mode;
  return raw === "on" ? "on" : raw === "shadow" ? "shadow" : "off";
}
