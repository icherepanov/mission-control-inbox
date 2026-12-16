/* One definition of the app_settings TTL cache: getSetting → stale? → fetch →
 * setSetting, shared by the roster, the workload and the routing options.
 * Semantics: serve fresh cache; refresh when stale; a refresh FAILURE
 * serves the stale copy (features degrade, never break); an EMPTY fetch
 * result is not cached over a non-empty one. */

import { getSetting, setSetting, type Db } from "@mission-control/db";

interface CacheRow<T> {
  value: T | null;
  fetchedAt: number;
}

export async function cachedFetch<T>(
  db: Db,
  key: string,
  ttlMs: number,
  fetcher: () => Promise<T>,
  isEmpty: (v: T) => boolean = () => false,
): Promise<T | null> {
  const cached = await getSetting<CacheRow<T>>(db, key, { value: null, fetchedAt: 0 });
  // != null also rejects a row in another shape ({users: [...]}): there
  // `value` is undefined, and it must never reach isEmpty. Such a row reads as
  // an empty cache, so one fetch rewrites it in this shape.
  const usable = cached.value != null && !isEmpty(cached.value);
  if (usable && Date.now() - cached.fetchedAt < ttlMs) return cached.value;
  try {
    const value = await fetcher();
    if (!isEmpty(value)) {
      await setSetting(db, key, { value, fetchedAt: Date.now() } as Record<string, unknown>);
      return value;
    }
    return usable ? cached.value : value;
  } catch (e) {
    console.warn(`[cache] ${key} refresh failed, serving stale:`, e instanceof Error ? e.message : e);
    return usable ? cached.value : null;
  }
}
