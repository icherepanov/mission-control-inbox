import { getDb } from "@mission-control/db";
import { proxyMedia } from "@/lib/file-proxy";
import { loadCredentials, sourceStatus } from "@/lib/services";
import { withSession } from "@/lib/session";

export const dynamic = "force-dynamic";
/** A video is streamed in Range-sized chunks, not one 200MB response, so this
 * bounds a chunk rather than the whole clip. 60s is the ceiling on every Vercel
 * plan, so it needs no plan-specific config. */
export const maxDuration = 60;

/** Files shared in Slack live on files.slack.com behind a Bearer token —
 * streamed through the owner's session and their own Slack user token.
 * Images and video: a teammate's screen recording plays on the card, so
 * watching it is not a trip to Slack. Documents still open in Slack via their
 * permalink. */
export async function GET(req: Request) {
  return withSession(async (userId) => {
    const db = getDb();
    const creds = await loadCredentials(db, userId);
    if (!sourceStatus(creds).slack || !creds.slack.userToken) {
      return new Response("Slack not connected", { status: 400 });
    }
    return proxyMedia(new URL(req.url).searchParams.get("u") ?? "", {
      host: "files.slack.com",
      auth: `Bearer ${creds.slack.userToken}`,
      allow: "image+video",
      range: req.headers.get("range"),
      notImageHint:
        "Slack returned its sign-in page instead of the file — reconnect Slack " +
        "on /connections to grant files:read",
    });
  });
}
