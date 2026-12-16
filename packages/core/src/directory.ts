/* ============================================================
 * Team directory: the workspace's people, fetched from Linear and
 * cached per user. One list serves three features —
 *   - the voice prompt's TEAM DIRECTORY (so "tag Jordan" resolves)
 *   - Linear @mentions: "@Jordan" in an approved draft becomes the
 *     member's PROFILE URL, which Linear converts server-side into a
 *     real notifying mention (the bare URL parses into a
 *     suggestion_userMentions node in the comment's bodyData)
 *   - email forwarding: "forward to Dana" resolves to dana@acme.example
 * ============================================================ */

import { personName } from "./text";

export interface TeamMember {
  /** Linear user UUID */
  id: string;
  /** Linear `name` — the raw email for accounts with no display name set */
  name: string;
  /** Linear handle, e.g. "alex", "max7" */
  displayName: string;
  email: string;
  /** profile URL exactly as Linear returns it — NEVER hand-built: the url
   * key can differ from the display name (max@acme.example lives at /max7) */
  url: string;
}

/** Human-facing label: "Jordan" for jordan@acme.example, "Alex Montgomery" as-is. */
export function memberLabel(m: TeamMember): string {
  return personName(m.name) || personName(m.email) || m.displayName;
}

export interface ResolvedTags {
  /** the text with resolvable @Name tokens replaced by profile URLs */
  body: string;
  /** members that will be MENTIONED when this posts — @tokens that
   * resolved plus any profile URL already present in the text */
  tagged: TeamMember[];
  /** @tokens that matched nobody (or were ambiguous) and stay plain text */
  unresolved: string[];
}

function norm(s: string): string {
  return s.trim().toLowerCase();
}

/** alias → members carrying it. First names collide ("Dana" x2), so the
 * value is a list and ambiguous aliases resolve to nobody. */
function aliasIndex(members: TeamMember[]): Map<string, TeamMember[]> {
  const idx = new Map<string, TeamMember[]>();
  const add = (alias: string, m: TeamMember) => {
    const key = norm(alias);
    if (!key) return;
    const list = idx.get(key);
    if (list) {
      if (!list.some((x) => x.id === m.id)) list.push(m);
    } else idx.set(key, [m]);
  };
  for (const m of members) {
    const label = memberLabel(m);
    add(label, m); // "Jordan Keller"
    add(label.split(/\s+/)[0] ?? "", m); // "Jordan"
    add(m.displayName, m); // "jordan" / "max7"
    add(m.email, m); // people also tag by email address
    add(m.email.split("@")[0] ?? "", m); // "jordan" from the address
  }
  return idx;
}

/** Token after "@": one or two words, or an email address. Two-word try
 * happens first so "@Dana Meyer" beats "@Dana". The lookbehind keeps the
 * @ inside a literal email ("max@acme.example") from matching. A word may
 * carry inner ' ’ . - and digits ("max7", "dana.m") but must END on a
 * letter or digit, so sentence punctuation ("@Jordan.") stays out of the
 * token. */
const WORD = "[\\p{L}](?:[\\p{L}\\d'’.-]*[\\p{L}\\d])?";
const MENTION_RE = new RegExp(
  `(?<![\\w.+-])@([\\w][\\w.+-]*@[\\w.-]+\\.\\w+|${WORD}(?:[ \\u00a0]${WORD})?)`,
  "gu",
);

/** "Jordan's" → "Jordan" — a possessive is a mention plus grammar. */
function stripPossessive(s: string): string {
  return s.replace(/['’][sS]$/, "");
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Replace @Name / @email tokens with the members' Linear profile URLs.
 * Longest match wins; an ambiguous first name stays plain text rather
 * than tagging the wrong person. Pure — shared by the API routes (the
 * actual transformation) and the review UI (the "Tags:" preview).
 */
export function resolveTagMentions(text: string, members: TeamMember[]): ResolvedTags {
  if (members.length === 0) return { body: text, tagged: [], unresolved: [] };
  const idx = aliasIndex(members);
  const tagged: TeamMember[] = [];
  const unresolved: string[] = [];
  const tag = (m: TeamMember) => {
    if (!tagged.some((t) => t.id === m.id)) tagged.push(m);
  };

  const lookup = (alias: string): TeamMember | undefined => {
    const hits = idx.get(norm(alias)) ?? idx.get(norm(stripPossessive(alias)));
    return hits && hits.length === 1 ? hits[0] : undefined;
  };

  let body = text;
  if (text.includes("@")) {
    body = text.replace(
      MENTION_RE,
      (full: string, token: string, offset: number, whole: string) => {
        const words = token.split(/[ \u00a0]/);
        let member = lookup(token);
        let consumed = token;
        // A two-word token that matched nobody backs off to the first word
        // alone ONLY when the second word doesn't read like a surname:
        // "@Jordan can you check" backs off, but "@Dana Solberg" (an
        // outsider sharing a member's first name) must NOT tag the
        // workspace's Dana. Unresolved beats wrong-person.
        const backedOff = !member && words.length === 2 && !/^\p{Lu}/u.test(words[1]);
        if (backedOff) {
          member = lookup(words[0]);
          consumed = words[0];
        }
        if (!member) {
          // report what the person MEANT: the name alone when the second
          // word was ordinary prose, the full token when it read like a name
          const label = "@" + (backedOff ? words[0] : token);
          if (!unresolved.includes(label)) unresolved.push(label);
          return full;
        }
        tag(member);
        const rest = consumed === token ? "" : full.slice(1 + consumed.length);
        // the URL must stay bare for Linear's parser — keep whitespace around it
        const next = rest || whole.slice(offset + full.length, offset + full.length + 1);
        const pad = next && !/^\s/.test(next) ? " " : "";
        return member.url + pad + rest;
      },
    );
  }

  // A profile URL already present in the text IS a mention the moment it
  // posts — count it, so the preview never under-reports who gets
  // notified. Boundary-guarded: /profiles/dana must not match inside
  // /profiles/danab.
  for (const m of members) {
    if (new RegExp(escapeRegExp(m.url) + "(?![\\w-])").test(body)) tag(m);
  }

  return { body, tagged, unresolved };
}

/** The prompt block listing who can be tagged / forwarded to. */
export function directoryPromptBlock(members: TeamMember[]): string {
  if (!members.length) return "";
  const lines = members.map((m) => {
    const label = memberLabel(m);
    const alias =
      norm(m.displayName) !== norm(label.split(/\s+/)[0] ?? "") ? ` (aka ${m.displayName})` : "";
    return `- ${label}${alias} <${m.email}>`;
  });
  return lines.join("\n");
}
