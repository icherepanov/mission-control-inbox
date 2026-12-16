import { USER_TOKEN_SCOPES } from "@mission-control/adapter-slack";
import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { withSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/* User-token scopes live in the adapter (USER_TOKEN_SCOPES) next to the check
 * that reports what a token is missing: a scope requested here but unknown
 * there, or the reverse, would make "connected" stop meaning "works".
 * The workspace app is installed once; each teammate authorizes it here to
 * mint THEIR OWN user token — no per-person bot, no admin console. */

/** Kick off the Slack user-token OAuth flow (one click, no token paste). */
export async function GET(req: Request) {
  return withSession(async () => {
    const clientId = process.env.SLACK_CLIENT_ID;
    if (!clientId) {
      return Response.redirect(
        new URL("/connections?slack=error&msg=Slack+app+not+configured", req.url),
      );
    }
    const state = randomBytes(16).toString("hex");
    (await cookies()).set("mc_slack_oauth_state", state, {
      httpOnly: true,
      maxAge: 600,
      path: "/",
      sameSite: "lax",
    });
    const origin = new URL(req.url).origin;
    const url = new URL("https://slack.com/oauth/v2/authorize");
    url.searchParams.set("client_id", clientId);
    // user_scope (NOT scope) → issues a user token in authed_user.access_token
    url.searchParams.set("user_scope", USER_TOKEN_SCOPES.join(","));
    url.searchParams.set("redirect_uri", `${origin}/api/connections/slack/callback`);
    url.searchParams.set("state", state);
    return Response.redirect(url);
  });
}
