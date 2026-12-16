/* ============================================================
 * Team directory cache. The directory (everyone on Linear, with the
 * profile URLs that make @mentions real) changes rarely but is needed
 * on every voice interpretation and every approved Linear write — so
 * it lives in app_settings (the no-migration JSON store) with a TTL,
 * and a fetch failure falls back to the stale copy rather than
 * degrading tagging to plain text.
 * ============================================================ */

import type { TeamMember } from "@mission-control/core";
import type { Db, ResolvedCredentials } from "@mission-control/db";
import { cachedFetch } from "@/lib/cache";
import { loadCredentials, sourceStatus, userAdapterContext } from "@/lib/services";

const ROSTER_TTL_MS = 12 * 3_600_000;

export function linearRosterKeyFor(userId: string): string {
  return `linear.roster:${userId.toLowerCase()}`;
}

/**
 * The user's team directory: cached Linear workspace people, refreshed
 * when older than 12h. Returns [] when Linear isn't connected — callers
 * treat an empty directory as "tagging unavailable", never as an error.
 */
export async function getTeamDirectory(
  db: Db,
  userId: string,
  creds?: ResolvedCredentials,
): Promise<TeamMember[]> {
  const resolved = creds ?? (await loadCredentials(db, userId));
  if (!sourceStatus(resolved).linear) return [];
  const users = await cachedFetch<TeamMember[]>(
    db,
    linearRosterKeyFor(userId),
    ROSTER_TTL_MS,
    async () => {
      const { fetchWorkspaceUsers } = await import("@mission-control/adapter-linear");
      return fetchWorkspaceUsers(await userAdapterContext(db, userId, resolved));
    },
    (v) => v.length === 0,
  );
  return users ?? [];
}
