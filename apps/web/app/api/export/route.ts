import { exportAll, getDb } from "@mission-control/db";
import { withSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Data export: dumps all items/decisions/rules as JSON. */
export async function GET() {
  return withSession(async (userId) => {
    const db = getDb();
    const dump = await exportAll(db, userId);
    return new Response(JSON.stringify(dump, null, 2), {
      headers: {
        "content-type": "application/json",
        "content-disposition": `attachment; filename="mission-control-export-${new Date().toISOString().slice(0, 10)}.json"`,
      },
    });
  });
}
