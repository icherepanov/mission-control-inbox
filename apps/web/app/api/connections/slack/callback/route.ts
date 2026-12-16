import { getDb, saveConnection } from "@mission-control/db";
import { cookies } from "next/headers";
import { withSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Slack OAuth callback: verify state, exchange the code for THIS user's
 * user token (authed_user.access_token), store it encrypted per-user. */
export async function GET(req: Request) {
  return withSession(async (userId) => {
    const url = new URL(req.url);
    const back = (q: string) => Response.redirect(new URL(`/connections?${q}`, req.url));

    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    const jar = await cookies();
    const expected = jar.get("mc_slack_oauth_state")?.value;
    jar.delete("mc_slack_oauth_state");

    if (!code) {
      return back(`slack=error&msg=${encodeURIComponent(url.searchParams.get("error") ?? "no code")}`);
    }
    if (!state || state !== expected) {
      return back("slack=error&msg=state+mismatch+—+try+again");
    }
    const clientId = process.env.SLACK_CLIENT_ID;
    const clientSecret = process.env.SLACK_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      return back("slack=error&msg=Slack+app+not+configured");
    }

    const res = await fetch("https://slack.com/api/oauth.v2.access", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: `${url.origin}/api/connections/slack/callback`,
      }),
    });
    const data = (await res.json()) as {
      ok: boolean;
      error?: string;
      authed_user?: { id?: string; access_token?: string; scope?: string };
    };
    const userToken = data.authed_user?.access_token;
    if (!data.ok || !userToken) {
      return back(`slack=error&msg=${encodeURIComponent(data.error ?? "no user token returned")}`);
    }
    await saveConnection(getDb(), userId, "slack", { userToken });
    return back("slack=connected");
  });
}
