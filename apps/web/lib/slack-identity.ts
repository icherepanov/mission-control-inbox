import { createHash } from "node:crypto";
import { getSetting, setSetting, type Db } from "@mission-control/db";

/** Whose Slack token this is. The sweep needs the member id to tell the
 * person's own messages and mentions from everyone else's, and a token always
 * knows it, so nobody has to look it up in Slack and type it in.
 *
 * Asked once per token and remembered: a new token may belong to another
 * account, so the answer is stored next to a fingerprint of the token (never
 * the token). A failed call returns undefined, and the next sweep asks again. */
export async function slackUserIdFor(
  db: Db,
  userId: string,
  token: string | undefined,
  fetcher: typeof fetch = fetch,
): Promise<string | undefined> {
  if (!token) return undefined;
  const key = `slack.member:${userId.toLowerCase()}`;
  const mark = createHash("sha256").update(token).digest("hex").slice(0, 16);
  const known = await getSetting<{ id?: string; mark?: string }>(db, key, {});
  if (known.id && known.mark === mark) return known.id;
  try {
    const res = await fetcher("https://slack.com/api/auth.test", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000),
    });
    const who = (await res.json()) as { ok?: boolean; user_id?: string; error?: string };
    if (!who.ok || !who.user_id) {
      console.warn("[slack] could not tell whose token this is:", who.error ?? `HTTP ${res.status}`);
      return undefined;
    }
    await setSetting(db, key, { id: who.user_id, mark });
    return who.user_id;
  } catch (err) {
    console.warn("[slack] could not tell whose token this is:", err instanceof Error ? err.message : err);
    return undefined;
  }
}
