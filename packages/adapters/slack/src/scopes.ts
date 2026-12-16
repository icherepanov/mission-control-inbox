/* ============================================================
 * Which Slack user-token scopes this app needs, and which ones a
 * given token is actually missing.
 *
 * Slack answers a request for a file the token may not read with
 * HTTP 200 and its HTML sign-in page — never an error code — so a
 * missing scope reaches the browser as an image that silently
 * refuses to paint. Reading the granted list turns that into a
 * sentence someone can act on.
 * ============================================================ */

/**
 * Every user-token scope the authorize URL asks for. One list, so the consent
 * screen and the "what is this token missing" check can never drift apart.
 */
export const USER_TOKEN_SCOPES = [
  "search:read",
  "channels:history",
  // channels:read / groups:read are what conversations.info needs for the
  // per-channel read cursor. Without them, inbound read-sync works for DMs
  // (im:read) but silently fails for channel cards.
  "channels:read",
  "channels:write",
  "files:read",
  "groups:history",
  "groups:read",
  "groups:write",
  "im:history",
  "im:read",
  "im:write",
  "mpim:history",
  "mpim:read",
  "mpim:write",
  "users:read",
  // which user groups the owner is in: Slack notifies on a group mention
  // exactly like on a mention by name
  "usergroups:read",
  "chat:write",
];

/** Scopes without which a whole feature stops working, and what breaks. */
export const REQUIRED_USER_SCOPES: Record<string, string> = {
  "channels:history": "reading public-channel mentions",
  "groups:history": "reading private-channel mentions",
  "im:history": "reading DMs",
  "search:read": "finding your mentions",
  "users:read": "showing who wrote what",
  "chat:write": "sending approved replies",
  // the bytes behind files.slack.com — inline previews of shared screenshots
  "files:read": "image previews of shared files",
  // the read cursor for channel cards — reading it in Slack clears the card
  "channels:read": "clearing channel cards you read in Slack",
  "groups:read": "clearing private-channel cards you read in Slack",
  "usergroups:read": "showing mentions of a group you are in (like @marketing)",
};

/** The scope a card needs to render a Slack upload inline. */
export const FILES_SCOPE = "files:read";

/** Parse Slack's `x-oauth-scopes` header (comma-separated, may be absent). */
export function parseGrantedScopes(header: string | null | undefined): string[] {
  return (header ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Required scopes this token does NOT have, in REQUIRED_USER_SCOPES order.
 * A missing/empty header means Slack told us nothing — claiming everything is
 * missing would put a false warning on a working connection, so return none.
 */
export function missingSlackScopes(header: string | null | undefined): string[] {
  const granted = new Set(parseGrantedScopes(header));
  if (granted.size === 0) return [];
  return Object.keys(REQUIRED_USER_SCOPES).filter((s) => !granted.has(s));
}
