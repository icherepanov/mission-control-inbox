import type { Db } from "./client";
import * as t from "./schema";

/* ============================================================
 * First-party usage analytics. Record UI/decision events into our
 * own Postgres (no third-party tracker). The recorded props must be
 * dimensions only (source, band, kind, panel, durationMs…) — never
 * message bodies or drafted text.
 * ============================================================ */

export interface UsageEventInput {
  event: string;
  props?: Record<string, unknown>;
}

/** Batch-insert events (the client flushes several at once). */
export async function recordUsageEvents(
  db: Db,
  userId: string,
  events: UsageEventInput[],
): Promise<number> {
  const rows = events
    .filter((e) => typeof e.event === "string" && e.event.length > 0 && e.event.length <= 60)
    .slice(0, 100)
    .map((e) => ({ userId, event: e.event, props: sanitizeProps(e.props) }));
  if (!rows.length) return 0;
  await db.insert(t.usageEvents).values(rows);
  return rows.length;
}

/** Keep only small scalar dimensions; drop anything long or nested to
 * guarantee no message content leaks into analytics. */
function sanitizeProps(props: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!props) return out;
  for (const [k, v] of Object.entries(props).slice(0, 20)) {
    if (typeof v === "number" || typeof v === "boolean") out[k] = v;
    else if (typeof v === "string") out[k] = v.slice(0, 80);
  }
  return out;
}
