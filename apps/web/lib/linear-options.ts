/* One definition of the cached Linear triage options (states, members,
 * priorities, teams, cycles, projects + the triage team id). Everything that
 * resolves names → ids server-side goes through this, so the cache key stays
 * one. */

import type { AdapterContext } from "@mission-control/core";
import type { Db } from "@mission-control/db";
import { cachedFetch } from "@/lib/cache";

export const OPTIONS_TTL_MS = 3_600_000;

/* The version is part of the key: bump it when the shape or the lookup of the
 * options changes, or rows cached before that are served for up to an hour. */
export function optionsKeyFor(userId: string): string {
  return `linear.route_options.v2:${userId.toLowerCase()}`;
}

export type TriageOptions = Awaited<
  ReturnType<typeof import("@mission-control/adapter-linear").fetchTriageOptions>
>;

/** states/projects/teams barely move; caching keeps every consumer fast */
export async function cachedTriageOptions(
  db: Db,
  userId: string,
  ctx: AdapterContext,
): Promise<TriageOptions | null> {
  const { fetchTriageOptions } = await import("@mission-control/adapter-linear");
  return cachedFetch<TriageOptions>(db, optionsKeyFor(userId), OPTIONS_TTL_MS, () =>
    fetchTriageOptions(ctx),
  );
}
