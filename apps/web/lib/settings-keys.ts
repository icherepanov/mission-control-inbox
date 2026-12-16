/* ============================================================
 * The app_settings KEYS in one place, so no two files build the same key by
 * hand. A key family lives here once, next to the shape it stores.
 * ============================================================ */

/** when this person last opened the app (OpenedStamp, lib/inactive): the
 * cron stops sweeping someone who has not for two weeks */
export const OPENED_PREFIX = "opened:";
export function openedKey(userId: string): string {
  return `${OPENED_PREFIX}${userId.toLowerCase()}`;
}

/** last successful sweep ({ ts }) — the header's "up to date" truth */
export function syncLastKey(userId: string): string {
  return `sync.last:${userId.toLowerCase()}`;
}

/** sources whose last sweep failed: Record<adapterId, { error, ts }> */
export function syncHealthKey(userId: string): string {
  return `sync.health:${userId.toLowerCase()}`;
}

/** team-scoped Linear routing state: which projects a team may file under */
export function teamProjectsKey(userId: string, teamId: string): string {
  return `linear.team_projects:${userId.toLowerCase()}:${teamId}`;
}

/** who-works-on-what snapshot for the routing prompt */
export function workloadKey(userId: string): string {
  return `linear.workload:${userId.toLowerCase()}`;
}

/** what this person has seen: SeenMap ({ since, ids: itemId → ts looked at }),
 * the row's "new" dot, the tab title's count and the notifications */
export function seenKey(userId: string): string {
  return `seen:${userId.toLowerCase()}`;
}
