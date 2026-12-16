import { loadFeed } from "@/lib/feed";
import { withSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  // the viewer's UTC offset in minutes (Date#getTimezoneOffset), so "today"
  // in the activity counts is the viewer's day, not the server's
  const tz = Number(new URL(req.url).searchParams.get("tz"));
  return withSession(async (userId) =>
    Response.json(await loadFeed(userId, { tzOffsetMin: Number.isFinite(tz) && Math.abs(tz) <= 840 ? tz : 0 })),
  );
}
