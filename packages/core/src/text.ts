import { slackEmoji } from "./emoji";
/* Shared text utilities: one definition for the adapters, the policy and the
 * UI. */

export function lower(x: unknown): string {
  return String(x ?? "").toLowerCase();
}

/** first matching keyword from list contained in haystack, else undefined */
export function anyIn(hay: unknown, list: string[] | undefined): string | undefined {
  const h = lower(hay);
  return (list ?? []).find((k) => k && h.includes(lower(k)));
}

/** People and partner lists (VIPs, team, bizdev) matched as WORDS, not
 * substrings. `anyIn` is a substring test, so the teammate entry "max" would
 * match `maxmail@bulkmail.example` and make a bulk digest "a teammate's email".
 * An entry with "@" is an address and still matches as a substring; a bare
 * name must sit on its own between non-alphanumerics ("dane@", "Dane Foley",
 * "(dane)"), so "max" ≠ "maxmail" and "cory" ≠ "mccory".
 *
 * Hyphens: a hyphenated COMPOUND WORD binds ("stand-up" is not the partner
 * "stand"), but a hyphen inside an address or domain does not: "vela-ai.example"
 * still names Vela, "nora-quinn@" still names Nora. The tell is what
 * follows the hyphenated tail: a "." or "@" means address, anything else
 * means prose. */
export function personIn(hay: unknown, list: string[] | undefined): string | undefined {
  const h = lower(hay);
  return (list ?? []).find((k) => {
    if (!k) return false;
    const needle = lower(k);
    if (needle.includes("@")) return h.includes(needle);
    const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // plain word boundary on both sides…
    if (new RegExp(`(^|[^a-z0-9-])${esc}([^a-z0-9-]|$)`).test(h)) return true;
    // …or a hyphenated tail that turns out to be part of an address/domain
    return new RegExp(`(^|[^a-z0-9-])${esc}(?:-[a-z0-9]+)+[.@]`).test(h);
  });
}

/** stable content hash (djb2) */
export function contentHash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  }
  return String(h);
}

/** normalize Slack markup: <@U..|name>, <#C..|chan>, <url|label>, entities */
export function cleanSlack(t: unknown, ownerSlackId?: string): string {
  return String(t ?? "")
    .replace(/<@[\w]+\|([^>]+)>/g, "@$1")
    .replace(/<@([\w]+)>/g, (_m, id) =>
      ownerSlackId && id === ownerSlackId ? "@me" : "@user",
    )
    .replace(/<#[\w]+\|([^>]+)>/g, "#$1")
    // "<!subteam^S0GRO|@gro>" → "@gro"; "<!here>" / "<!channel|channel>" → "@here"
    .replace(/<!subteam\^[\w]+\|@?([^>]+)>/g, "@$1")
    .replace(/<!subteam\^[\w]+>/g, "@group")
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, "@$1")
    .replace(/<(https?:[^>|]+)\|[^>]+>/g, "$1")
    .replace(/<(https?:[^>]+)>/g, "$1")
    // "give Max (<mailto:max@acme.example|max@acme.example>) access" → the bare address
    .replace(/<mailto:([^>|]+)(?:\|[^>]*)?>/g, "$1")
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}

/** Every markdown image URL in the text, in order, deduped. Captured BEFORE
 * stripMd runs — stripMd flattens images to "[img]", and a card that wants to
 * SHOW the image needs the URL that placeholder replaced. */
export function imageUrls(md: unknown): string[] {
  const out: string[] = [];
  for (const m of String(md ?? "").matchAll(/!\[[^\]]*\]\(([^)\s]+)[^)]*\)/g)) {
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/** flatten markdown to plain text for snippets */
export function stripMd(t: unknown): string {
  return String(t ?? "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "[img]")
    .replace(/\[([^\]]*)\]\(<?([^)>\s]*)>?\)/g, "$1 $2")
    .replace(/<[^>]+>/g, "")
    // emphasis, headings, quotes and rules: left in, a card would show
    // literal "## Launch Checklist **Type:** …" where text is expected
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/^\s{0,3}([-*_]\s*){3,}$/gm, " ")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(?<![\w*])[*_](?=\S)([^*_]+?)(?<=\S)[*_](?![\w*])/g, "$1")
    // any ** left over is unpaired (the source was truncated mid-emphasis).
    // Single asterisks are NOT touched: "2 * 3" is arithmetic, not markup.
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ")
    // a marker left dangling because the text was TRUNCATED mid-emphasis has no
    // partner to match, so clean the tail explicitly
    .replace(/[*_#>\s]+$/, "")
    .trim();
}

/** The marks markdown lets a writer escape. Held as private-use characters
 * while the markup is read, so "\\*not bold\\*" stays literal, and put back
 * at the end. */
const ESCAPABLE = "\\`*_{}[]()#+-.!~>|";

/**
 * Text a person READS on a card: the markup gone, the shape kept. stripMd
 * flattens everything into one line, which suits a snippet and a prompt but
 * makes a wall of every list and paragraph, drops code blocks whole and
 * deletes "<beatrice@acme.example>" along with real tags.
 *
 * Kept: line breaks (at most one blank line in a row), the words inside code,
 * emphasis and links, addresses in angle brackets. Gone: the marks
 * themselves, markdown escapes ("\\~30s"), Slack's unresolved tags, emoji
 * shortcodes (see slackEmoji), zero-width characters.
 */
export function readableText(t: unknown): string {
  let x = String(t ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u200b\u2060\ufeff]/g, "")
    .replace(/\u00a0/g, " ");
  // hold escaped marks so the rules below cannot read them as markup
  x = x.replace(/\\([\\`*_{}[\]()#+\-.!~>|])/g, (_m, c: string) => String.fromCharCode(0xe100 + ESCAPABLE.indexOf(c)));
  // a Slack link whose "|" arrived encoded ("<https://…/APP-412%7CAPP-412>")
  // reads as one broken URL; it is the link before the bar
  x = x.replace(/<(https?:\/\/[^>\s]+?)%7C[^>]*>/gi, "<$1>");
  x = cleanSlack(x)
    .replace(/<#[A-Z0-9]+>/g, "#channel")
    .replace(/<(https?:\/\/[^>\s]+)>/g, "$1")
    // pictures render on their own; "[img]" is stripMd's stand-in for one
    .replace(/!\[[^\]]*\]\([^)]*\)|\[img\]/g, "")
    .replace(/\[([^\]]+)\]\(<?([^)>\s]+)>?\)/g, (_m, txt: string, url: string) => (txt === url ? url : `${txt} ${url}`))
    // a language tag is one word on the fence's own line; "```Export failed```"
    // on one line is all content
    .replace(/```(?:[a-z0-9+#-]*\n)?([\s\S]*?)```/gi, (_m, code: string) => code.replace(/^\n+|\n+$/g, ""))
    .replace(/```/g, "")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]{0,3}>[ \t]?/gm, "")
    .replace(/^[ \t]{0,3}([-*_][ \t]*){3,}$/gm, "")
    .replace(/^([ \t]*)[*+-][ \t]+/gm, "$1• ")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    // *bold* (Slack) and *italic*; underscores inside ("plan_eligible") allowed
    .replace(/(?<![\w*])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![\w*])/g, "$1")
    // _italic_, never inside a snake_case word
    .replace(/(?<![\w_])_(?=\S)([^_\n]+?)(?<=\S)_(?![\w_])/g, "$1")
    .replace(/\*\*/g, "")
    // what is left unpaired was cut mid-emphasis or mid-code: a star touching
    // a word on one side only ("*Hi team" with no partner), a lone backtick.
    // "2 * 3" keeps its star.
    .replace(/(^|\s)\*(?=[^\s*])/gm, "$1")
    .replace(/(?<=[^\s*])\*(?=\s|$)/gm, "")
    .replace(/`/g, "");
  x = slackEmoji(x)
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n");
  return x.replace(/[\ue100-\ue11f]/g, (c) => ESCAPABLE[c.charCodeAt(0) - 0xe100] ?? "").trim();
}

/** Space-insensitive label key: the model's "Todo" must match a team's
 * "To Do", a "High" a "high ". One definition for every name matcher. */
export function labelKey(s: unknown): string {
  return String(s ?? "").trim().toLowerCase().replace(/\s+/g, "");
}

/**
 * The sender's organisation, when they are OUTSIDE the company: the domain of
 * their address, minus the noise that carries no meaning ("mail.", "email.").
 * Returns undefined for a colleague, for a missing address, and for the free
 * mail hosts where the domain says nothing about who they are.
 *
 * "Carla sent me an email" is not a brief. "Carla at vela.example" is.
 */
const FREE_MAIL = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com",
  "yahoo.com", "icloud.com", "me.com", "proton.me", "protonmail.com", "yandex.ru",
  "mail.ru", "qq.com", "aol.com", "gmx.com", "web.de", "fastmail.com",
]);

export function senderOrg(
  fromEmail: string | undefined,
  ownDomain: string | undefined,
): string | undefined {
  const email = lower(fromEmail ?? "").trim();
  const at = email.lastIndexOf("@");
  if (at < 1) return undefined;
  const domain = email.slice(at + 1).replace(/^(mail|email|e|smtp|mx)\./, "");
  if (!domain.includes(".")) return undefined;
  const own = lower(ownDomain ?? "").trim();
  // a colleague's domain says nothing new, and neither does a webmail host
  if (own && (domain === own || domain.endsWith("." + own))) return undefined;
  if (FREE_MAIL.has(domain)) return undefined;
  // a sending service is not the counterparty's company
  if (/(sendgrid|mailgun|amazonses|sparkpost|mandrill|postmark)/.test(domain)) return undefined;
  return domain;
}

/** extract bare email address from a "Name <email>" style string */
export function extractEmail(from: string): string | undefined {
  return (String(from ?? "").match(/[\w.+-]+@[\w.-]+/) ?? [])[0];
}

/** Does this string carry an email and nothing else worth showing? */
function isBareEmail(s: string): boolean {
  return /^[\w.+-]+@[\w.-]+\.\w+$/.test(s);
}

/** "dane foley" → "Dane Foley". Slack hands back all-lowercase real names
 * as people typed them at signup; capitalize ONLY when the whole string is
 * lowercase, so "McDonald" and "Dana M" pass through untouched. */
function titleCaseIfLower(s: string): string {
  if (/\p{Lu}/u.test(s)) return s;
  return s.replace(/\p{L}[\p{L}'’-]*/gu, (w) => w.charAt(0).toUpperCase() + w.slice(1));
}

/**
 * A person's name fit to show a human. Sources are inconsistent about this:
 * Linear returns the EMAIL as `name` for accounts that never set a display
 * name, and Gmail's From often carries `"Name" <addr>` or just the address.
 * Rendered raw, that puts "jordan@acme.example commented" on cards and into
 * the AI briefs, since the model is handed the same string.
 *
 *   'Anna Kovacs'                -> 'Anna Kovacs'   (already human, untouched)
 *   'Jordan Keller <r@acme.example>'  -> 'Jordan Keller'
 *   'jordan@acme.example'             -> 'Jordan'
 *   'dana.m@acme.example'             -> 'Dana M'
 *   'mary-jane_watson@x.io'      -> 'Mary Jane Watson'
 *
 * Never invents a surname: an address with no separator yields one name.
 */
export function personName(raw: unknown): string {
  let s = String(raw ?? "").trim();
  if (!s) return "";
  // "Display Name <addr@host>": keep the display part, or unwrap the bare
  // address when there is no display part
  const angled = s.match(/^(.*?)\s*<([^>]*)>$/);
  if (angled) s = (angled[1].trim() || angled[2].trim()).trim();
  s = s.replace(/^["'](.*)["']$/, "$1").trim();
  if (!isBareEmail(s)) return titleCaseIfLower(s);
  const local = s.slice(0, s.indexOf("@"));
  const words = local
    .split(/[._\-+]+/)
    .map((w) => w.replace(/\d+$/, ""))
    .filter(Boolean);
  if (!words.length) return s;
  return words
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}
