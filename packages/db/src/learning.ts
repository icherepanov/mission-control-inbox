import { and, desc, eq, ne, sql } from "drizzle-orm";
import type { Db } from "./client";
import * as t from "./schema";

/* ============================================================
 * The style pass's storage: the owner's approved drafts (scope "style")
 * and the profile distilled from them (scope "preference"), which the
 * enricher's MemorySnapshot reads when it drafts a reply.
 * ============================================================ */

const STYLE_EXAMPLE_CAP = 700;
const STYLE_EXAMPLES_KEPT = 40;

/** Persist an approved draft as a style example (scope "style"). The
 * learning pass distills these into the style profile fact. */
export async function recordStyleExample(
  db: Db,
  userId: string,
  kind: string,
  text: string,
): Promise<void> {
  const trimmed = text.trim().slice(0, STYLE_EXAMPLE_CAP);
  if (!trimmed) return;
  await db.insert(t.facts).values({ userId, scope: "style", subject: kind, text: trimmed });
  // keep the table bounded — drop everything past the newest N examples
  await db.execute(sql`
    DELETE FROM facts
    WHERE user_id = ${userId} AND scope = 'style' AND subject <> 'style profile'
      AND id NOT IN (
        SELECT id FROM facts
        WHERE user_id = ${userId} AND scope = 'style' AND subject <> 'style profile'
        ORDER BY ts DESC LIMIT ${STYLE_EXAMPLES_KEPT}
      )`);
}

/** The owner's newest approved drafts, the style pass's only input. */
export async function listStyleExamples(
  db: Db,
  userId: string,
  limit = 20,
): Promise<{ kind: string; text: string }[]> {
  const rows = await db
    .select({ subject: t.facts.subject, text: t.facts.text })
    .from(t.facts)
    .where(and(eq(t.facts.userId, userId), eq(t.facts.scope, "style"), ne(t.facts.subject, "style profile")))
    .orderBy(desc(t.facts.ts))
    .limit(limit);
  return rows.map((r) => ({ kind: r.subject, text: r.text }));
}

/** How many of the owner's corrections the briefs carry: the newest ones. */
const CORRECTIONS_KEPT = 30;

/** Keep one thing the owner says the assistant got wrong ("this was not
 * noise: emails about the security review always need me"). The brief prompt
 * reads the newest ones, so the next brief applies them. */
export async function saveCorrection(db: Db, userId: string, text: string): Promise<void> {
  const trimmed = text.trim().slice(0, 600);
  if (!trimmed) return;
  await db.insert(t.facts).values({ userId, scope: "preference", subject: "correction", text: trimmed });
  await db.execute(sql`
    DELETE FROM facts
    WHERE user_id = ${userId} AND scope = 'preference' AND subject = 'correction'
      AND id NOT IN (
        SELECT id FROM facts
        WHERE user_id = ${userId} AND scope = 'preference' AND subject = 'correction'
        ORDER BY ts DESC, id DESC LIMIT ${CORRECTIONS_KEPT}
      )`);
}

/** The owner's corrections, newest first. */
export async function listCorrections(db: Db, userId: string, limit = 20): Promise<string[]> {
  const rows = await db
    .select({ text: t.facts.text })
    .from(t.facts)
    .where(and(eq(t.facts.userId, userId), eq(t.facts.scope, "preference"), eq(t.facts.subject, "correction")))
    .orderBy(desc(t.facts.ts), desc(t.facts.id))
    .limit(limit);
  return rows.map((r) => r.text);
}

/** Store/refresh the distilled style profile where the enricher's
 * MemorySnapshot picks it up (scope "preference", subject "style profile"). */
export async function saveStyleProfile(db: Db, userId: string, text: string): Promise<void> {
  const trimmed = text.trim();
  if (!trimmed) return;
  await db
    .delete(t.facts)
    .where(
      and(eq(t.facts.userId, userId), eq(t.facts.scope, "preference"), eq(t.facts.subject, "style profile")),
    );
  await db
    .insert(t.facts)
    .values({ userId, scope: "preference", subject: "style profile", text: trimmed });
}
