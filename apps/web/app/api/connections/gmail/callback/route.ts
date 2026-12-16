import { getConnectionTokens, getDb, saveConnection } from "@mission-control/db";
import { cookies } from "next/headers";
import { withSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** OAuth callback: verify state, exchange the code, store the refresh
 * token encrypted in the connections table. */
export async function GET(req: Request) {
  return withSession(async (userId) => {
    const url = new URL(req.url);
    const back = (q: string) => Response.redirect(new URL(`/connections?${q}`, req.url));

    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    const jar = await cookies();
    const expected = jar.get("mc_gmail_oauth_state")?.value;
    jar.delete("mc_gmail_oauth_state");

    if (!code) {
      return back(`gmail=error&msg=${encodeURIComponent(url.searchParams.get("error") ?? "no code")}`);
    }
    if (!state || state !== expected) {
      return back("gmail=error&msg=state+mismatch+—+try+again");
    }

    const db = getDb();
    const stored = await getConnectionTokens(db, userId, "gmail");
    const clientId = stored?.clientId ?? process.env.GOOGLE_OAUTH_CLIENT_ID;
    const clientSecret = stored?.clientSecret ?? process.env.GOOGLE_OAUTH_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      return back("gmail=error&msg=client+credentials+missing");
    }

    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        grant_type: "authorization_code",
        redirect_uri: `${url.origin}/api/connections/gmail/callback`,
      }),
    });
    const token = (await tokenRes.json()) as {
      refresh_token?: string;
      scope?: string;
      error_description?: string;
      error?: string;
    };
    if (!token.refresh_token) {
      return back(
        `gmail=error&msg=${encodeURIComponent(token.error_description ?? token.error ?? "no refresh token returned")}`,
      );
    }
    await saveConnection(db, userId, "gmail", {
      refreshToken: token.refresh_token,
      ...(token.scope ? { grantedScopes: token.scope } : {}),
    });
    return back("gmail=connected");
  });
}
