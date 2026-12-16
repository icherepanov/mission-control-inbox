import { getDb, rowToCanonical } from "@mission-control/db";
import { loadCredentials, loadOwnedItem, sourceStatus, userAdapterContext } from "@/lib/services";
import { withSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Lazy full content for the in-card panels: full email thread (gmail),
 * issue description + discussion (linear). Live fetch when credentials
 * exist, otherwise falls back to the content stored at ingest. */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return withSession(async (userId) => {
    const { id: rawId } = await params;
    const id = decodeURIComponent(rawId);
    const db = getDb();
    // independent reads: the item and the credentials, together
    const [row, creds] = await Promise.all([loadOwnedItem(db, userId, id), loadCredentials(db, userId)]);
    const item = rowToCanonical(row);
    const status = sourceStatus(creds);
    const ctx = await userAdapterContext(db, userId, creds);

    try {
      if (item.source === "gmail" && status.gmail) {
        const { fetchFullThread } = await import("@mission-control/adapter-gmail");
        const threadId = item.id.replace(/^gmail:/, "");
        const full = await fetchFullThread(ctx, threadId);
        return Response.json({ full });
      }
      // only ISSUE cards have an issue to fetch — a bare Linear notification
      // card (linear:notif:<id>: pull-request review, project update) carries
      // no issue id, so it falls through to its stored content below
      if (item.source === "linear" && status.linear && item.sourceMeta.key) {
        const { fetchIssueDetail } = await import("@mission-control/adapter-linear");
        const issueId = item.id.replace(/^linear:/, "");
        const detail = await fetchIssueDetail(ctx, issueId);
        return Response.json({ detail });
      }
    } catch (e) {
      // fall through to stored content — but say so in the log: a dead
      // credential otherwise shows up only as "the card never loads more"
      console.warn(`[items/full] live fetch for ${item.source} failed:`, e instanceof Error ? e.message : e);
    }

    // stored fallback
    if (item.source === "gmail") {
      return Response.json({
        full: (item.body.thread ?? []).map((m) => ({
          from: m.from,
          me: m.me ?? false,
          ts: m.ts,
          text: m.text,
        })),
        stored: true,
      });
    }
    return Response.json({
      detail: {
        description: item.body.full ?? item.body.snippet,
        comments: item.body.thread ?? [],
        attachments: [],
      },
      stored: true,
    });
  });
}
