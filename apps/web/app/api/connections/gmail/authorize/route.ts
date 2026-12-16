import { randomBytes } from "node:crypto";
import { getConnectionTokens, getDb } from "@mission-control/db";
import { cookies } from "next/headers";
import { withSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/* readonly = feed ingestion; send = replies the person approved;
 * modify = done→mark-read outbound sync. Re-running the consent flow
 * upgrades an old readonly-only grant. */
const SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.modify",
  // the next-meeting widget; tokens minted before this scope existed keep
  // working for mail and show "reconnect Google" on the calendar widget
  "https://www.googleapis.com/auth/calendar.readonly",
  // answering meeting invitations from the card (Yes / Maybe / No writes the
  // person's own responseStatus and notifies the organizer)
  "https://www.googleapis.com/auth/calendar.events",
];

/** Kick off the Google consent flow. Requires clientId/clientSecret to
 * be saved on the Connections screen first (per-company OAuth app); the
 * callback stores the refresh token encrypted. */
export async function GET(req: Request) {
  return withSession(async (userId) => {
    const stored = await getConnectionTokens(getDb(), userId, "gmail");
    const clientId = stored?.clientId ?? process.env.GOOGLE_OAUTH_CLIENT_ID;
    if (!clientId) {
      return Response.redirect(
        new URL("/connections?gmail=error&msg=Save+the+OAuth+client+ID+first", req.url),
      );
    }
    const state = randomBytes(16).toString("hex");
    (await cookies()).set("mc_gmail_oauth_state", state, {
      httpOnly: true,
      maxAge: 600,
      path: "/",
      sameSite: "lax",
    });
    const origin = new URL(req.url).origin;
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", `${origin}/api/connections/gmail/callback`);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", SCOPES.join(" "));
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("state", state);
    return Response.redirect(url);
  });
}
