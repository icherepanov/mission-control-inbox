import { eq, isNotNull } from "drizzle-orm";
import type { Db } from "./client";
import * as t from "./schema";

/* ============================================================
 * Per-person profiles (multi-user). A profile is who the person is
 * for the adapters + prompts (identity) plus their scoring prefs.
 * Org-level settings stay in the instance config; the profile
 * overlays the person-specific fields.
 * ============================================================ */

export interface UserProfile {
  userId: string;
  name: string;
  firstName: string;
  role: string;
  slackUserId?: string;
  linearUserEmail?: string;
  prefs: Record<string, unknown>;
  onboardedAt: number | null;
}

function rowToProfile(row: typeof t.userProfiles.$inferSelect): UserProfile {
  return {
    userId: row.userId,
    name: row.name,
    firstName: row.firstName,
    role: row.role,
    ...(row.slackUserId ? { slackUserId: row.slackUserId } : {}),
    ...(row.linearUserEmail ? { linearUserEmail: row.linearUserEmail } : {}),
    prefs: row.prefs,
    onboardedAt: row.onboardedAt?.getTime() ?? null,
  };
}

export async function getUserProfile(db: Db, userId: string): Promise<UserProfile | null> {
  const rows = await db
    .select()
    .from(t.userProfiles)
    .where(eq(t.userProfiles.userId, userId))
    .limit(1);
  return rows.length ? rowToProfile(rows[0]) : null;
}

export async function saveUserProfile(
  db: Db,
  userId: string,
  patch: Partial<Omit<UserProfile, "userId" | "onboardedAt">> & { onboarded?: boolean },
): Promise<void> {
  const existing = await getUserProfile(db, userId);
  const values = {
    name: patch.name ?? existing?.name ?? userId.split("@")[0],
    firstName:
      patch.firstName ?? existing?.firstName ?? (patch.name ?? userId).split(/[\s@.]/)[0],
    role: patch.role ?? existing?.role ?? "",
    slackUserId: patch.slackUserId ?? existing?.slackUserId ?? null,
    linearUserEmail: patch.linearUserEmail ?? existing?.linearUserEmail ?? null,
    prefs: { ...(existing?.prefs ?? {}), ...(patch.prefs ?? {}) },
    ...(patch.onboarded ? { onboardedAt: new Date() } : {}),
    updatedAt: new Date(),
  };
  await db
    .insert(t.userProfiles)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: t.userProfiles.userId, set: values });
}

/** Every person who finished onboarding — the cron fans out over these. */
export async function listOnboardedUsers(db: Db): Promise<string[]> {
  const rows = await db
    .select({ userId: t.userProfiles.userId })
    .from(t.userProfiles)
    .where(isNotNull(t.userProfiles.onboardedAt));
  return rows.map((r) => r.userId);
}
