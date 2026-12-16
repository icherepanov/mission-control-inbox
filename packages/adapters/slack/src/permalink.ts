/* Slack message permalinks.
 *
 * Only the mentions lane gets links for free: search.messages returns a
 * permalink per match. The DM lane reads conversations.history, which returns
 * none, and the bare "https://app.slack.com" does not open the message.
 *
 * Slack's archive URL is derivable from what history already hands us, so a
 * link costs no extra API call per message: one workspace origin (learned once,
 * then carried in the poll cursor) plus the channel id and the message ts.
 *
 *   https://acme.slack.com/archives/D08ABC/p1784415600000100
 *   https://acme.slack.com/archives/C0GEN/p1784415600000100?thread_ts=1784415600.000100&cid=C0GEN
 */

/** The workspace origin out of any Slack URL — a search permalink or the `url`
 * auth.test reports. Returns undefined for anything that cannot anchor a
 * message: app.slack.com is the generic web client and slack.com the marketing
 * site, and an /archives/ path on either one opens Slack without ever reaching
 * the message. */
export function slackHost(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return undefined;
  }
  if (u.protocol !== "https:") return undefined;
  const h = u.hostname.toLowerCase();
  // Enterprise Grid workspaces live at <org>.enterprise.slack.com, so match on
  // the suffix rather than a single label
  if (!h.endsWith(".slack.com")) return undefined;
  if (h === "app.slack.com" || h === "files.slack.com") return undefined;
  return u.origin;
}

/** Slack's `p<ts>` message anchor: the ts with its dot removed, microseconds
 * padded. A ts that arrived as "1784415600.0001" still has to render as
 * p1784415600000100, or the anchor points at no message at all. */
function anchor(ts: string): string {
  const [sec = "", frac = ""] = ts.split(".");
  return "p" + sec + frac.slice(0, 6).padEnd(6, "0");
}

/** The permalink for one message. `threadTs` matters: without it Slack opens
 * the channel at the root message and a reply stays buried in the thread. */
export function slackPermalink(
  host: string,
  msg: { channelId: string; ts: string; threadTs?: string | null },
): string | undefined {
  if (!msg.channelId || !msg.ts) return undefined;
  const base = `${host}/archives/${msg.channelId}/${anchor(msg.ts)}`;
  // a thread ROOT is just a channel message; only a reply needs the params
  if (!msg.threadTs || msg.threadTs === msg.ts) return base;
  return `${base}?thread_ts=${msg.threadTs}&cid=${msg.channelId}`;
}
