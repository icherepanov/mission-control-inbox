import { getDb } from "@mission-control/db";
import { proxyMedia } from "@/lib/file-proxy";
import { loadCredentials, sourceStatus } from "@/lib/services";
import { withSession } from "@/lib/session";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Task screenshots stored on uploads.linear.app, which requires an
 * Authorization header — streamed through the owner's session and their own
 * Linear credentials. Host-pinned in lib/file-proxy.ts. */
export async function GET(req: Request) {
  return withSession(async (userId) => {
    const db = getDb();
    const creds = await loadCredentials(db, userId);
    if (!sourceStatus(creds).linear) {
      return new Response("Linear not connected", { status: 400 });
    }
    const { apiKey, accessToken } = creds.linear;
    const auth = apiKey ?? (accessToken ? `Bearer ${accessToken}` : "");
    if (!auth) return new Response("Linear not connected", { status: 400 });

    // images only: nothing in the Linear lane renders video today
    return proxyMedia(new URL(req.url).searchParams.get("u") ?? "", {
      host: "uploads.linear.app",
      auth,
    });
  });
}
