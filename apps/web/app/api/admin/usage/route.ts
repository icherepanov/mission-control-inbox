import { getDb, schema } from "@mission-control/db";
import { and, count, countDistinct, gte } from "drizzle-orm";
import { isOwnerEmail, withSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** GET /api/admin/usage?days=60 (instance owner only): how often each
 * feature was used, team-wide — usage events and audited actions by name,
 * with the number of people behind each. Counts only, no content. It is
 * what decides which features earn their place. */
export async function GET(req: Request) {
  return withSession(async (userId) => {
    if (!isOwnerEmail(userId)) return Response.json({ error: "Only the instance owner can see usage." }, { status: 403 });
    const days = Math.min(Math.max(Number(new URL(req.url).searchParams.get("days")) || 60, 1), 365);
    const since = new Date(Date.now() - days * 86_400_000);
    const db = getDb();
    const [events, audits] = await Promise.all([
      db
        .select({ name: schema.usageEvents.event, n: count(), people: countDistinct(schema.usageEvents.userId) })
        .from(schema.usageEvents)
        .where(and(gte(schema.usageEvents.createdAt, since)))
        .groupBy(schema.usageEvents.event),
      db
        .select({ name: schema.auditLog.what, n: count(), people: countDistinct(schema.auditLog.userId) })
        .from(schema.auditLog)
        .where(and(gte(schema.auditLog.createdAt, since)))
        .groupBy(schema.auditLog.what),
    ]);
    const sort = <T extends { n: number }>(r: T[]) => r.sort((a, b) => b.n - a.n);
    return Response.json({ days, events: sort(events), audits: sort(audits) }, { headers: { "Cache-Control": "no-store" } });
  });
}
