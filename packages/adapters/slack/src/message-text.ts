/* ------------------------------------------------------------
 * What a message actually SAYS.
 *
 * `text` is not the whole story. Slack puts the words somewhere else for two
 * everyday cases, and reading only `text` turns both into a blank card:
 *
 *  - a FORWARDED message (share a message into a DM) posts with text: "" and
 *    the original in attachments[0]: author_name, the text, the channel it
 *    came from.
 *  - a message built only of BLOCKS (app posts, and anything composed in the
 *    newer editor) can carry an empty `text` mirror.
 *
 * A link unfurl is also an attachment, so those are folded in ONLY when the
 * message says nothing itself — otherwise every pasted link would be repeated
 * back under the sentence that already contains it.
 * ---------------------------------------------------------- */

interface AttachmentLike {
  text?: string;
  fallback?: string;
  title?: string;
  pretext?: string;
  author_name?: string;
  author_subname?: string;
  channel_name?: string;
  service_name?: string;
  is_msg_unfurl?: boolean;
  files?: unknown;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** A forwarded message, rendered as the quote it is. */
function shareText(a: AttachmentLike): string {
  const who = str(a.author_name) || str(a.author_subname);
  const body = str(a.text) || str(a.fallback);
  if (!body) return "";
  const channel = str(a.channel_name);
  const head = who ? (channel ? `${who} in #${channel}` : who) : channel ? `#${channel}` : "forwarded";
  return `↪ ${head}: ${body}`;
}

/** An unfurl / bot card, rendered as its title + body. */
function unfurlText(a: AttachmentLike): string {
  const parts = [str(a.pretext), str(a.title), str(a.text) || str(a.fallback)].filter(Boolean);
  return parts.join(" — ");
}

function blockList(raw: unknown, depth: number, sep: string): string {
  if (!Array.isArray(raw)) return "";
  return raw
    .map((b) => blockText(b, depth))
    .filter(Boolean)
    .join(sep);
}

/** Depth-first walk of Block Kit for anything readable. The pieces of a
 * rich_text_section are INLINE ("Hi " + "@theo" + " — see this"), so they join
 * with nothing; separate blocks join with newlines. */
function blockText(raw: unknown, depth = 0): string {
  if (depth > 8 || !raw) return "";
  if (Array.isArray(raw)) return blockList(raw, depth + 1, "\n");
  if (typeof raw !== "object") return "";
  const b = raw as Record<string, unknown>;
  const type = str(b.type);
  // NOT trimmed: the pieces of a sentence are separate leaves, and the spaces
  // between them live at the edges ("Deploy finished — " + "build 91" + " is
  // live"). messageText trims the finished string instead.
  if (type === "text" || type === "mrkdwn" || type === "plain_text") {
    return typeof b.text === "string" ? b.text : "";
  }
  if (type === "link") return str(b.text) || str(b.url);
  if (type === "emoji") return str(b.name) ? `:${str(b.name)}:` : "";
  // keep the raw form: the sweep's own mention pass turns it into "@Theo"
  if (type === "user") return str(b.user_id) ? `<@${str(b.user_id)}>` : "";
  const sep = type === "rich_text_section" ? "" : "\n";
  const parts: string[] = [];
  // a section carries {text:{type:"mrkdwn", text:"…"}}; a leaf carries a string
  if (b.text && typeof b.text === "object") parts.push(blockText(b.text, depth + 1));
  else if (str(b.text)) parts.push(str(b.text));
  parts.push(blockList(b.elements, depth + 1, sep));
  parts.push(blockList(b.fields, depth + 1, sep));
  parts.push(blockList(b.blocks, depth + 1, sep));
  return parts.filter(Boolean).join(sep);
}

/** Everything the message says: its own text, plus any forwarded message it
 * carries, plus (only when it would otherwise be blank) unfurls and blocks. */
export function messageText(msg: {
  text?: string;
  attachments?: unknown;
  blocks?: unknown;
}): string {
  const own = str(msg.text);
  const attachments: AttachmentLike[] = Array.isArray(msg.attachments)
    ? (msg.attachments as AttachmentLike[]).filter((a) => a && typeof a === "object")
    : [];

  // a forward is CONTENT, not decoration: it rides along even when the
  // forwarder wrote a note of their own
  const shares = attachments
    .filter((a) => a.is_msg_unfurl || str(a.author_name) || str(a.channel_name))
    .map(shareText)
    .filter(Boolean);

  const parts = [own, ...shares].filter(Boolean);
  if (parts.length) return parts.join("\n");

  // nothing yet — now the unfurls and blocks are all there is
  const rest = attachments.map(unfurlText).filter(Boolean);
  if (rest.length) return rest.join("\n");
  return blockText(msg.blocks).trim();
}
