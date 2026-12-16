/* Gmail send: send an approved reply into an
 * existing thread — or forward a received email to a teammate — as the
 * owner. Needs the gmail.send scope — the Connections screen re-consent
 * flow grants it. Only called AFTER the owner approves the drafted text
 * AND (for forwards) the recipient shown on screen. */

import type { gmail_v1 } from "@googleapis/gmail";
import { isAdapterContext, type AdapterContext } from "@mission-control/core";
import { createOAuthGmailClient, type GmailClient } from "./client";
import { fromAddress, isOwnerAddress, header as mapHeader } from "./map";
import { classifyGoogleFailure } from "./errors";
import { extractPlainText } from "./full";

const REPLY_HEADERS = ["Subject", "From", "To", "Cc", "Reply-To", "Message-ID", "References"];

export interface GmailSendResult {
  ok: boolean;
  id?: string;
  to?: string;
  /** who else got it (reply all) */
  cc?: string[];
  /** true when the failure is a missing gmail.send scope → re-consent */
  needsReconnect?: boolean;
  error?: string;
}

/** map.ts owns the one header lookup; "" keeps the result a plain string. */
const header = (msg: gmail_v1.Schema$Message | undefined, name: string): string =>
  mapHeader(msg, name) ?? "";

/** Was this message sent BY the owner? One implementation for every path. */
function isFromOwner(msg: gmail_v1.Schema$Message, owner: string): boolean {
  return isOwnerAddress(header(msg, "From"), owner);
}

/** RFC 2047 B-encode a header value when it contains non-ASCII. */
export function encodeHeader(value: string): string {
  // eslint-disable-next-line no-control-regex
  if (!/[^\x00-\x7F]/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

/** Build a threaded reply as an RFC 2822 message, base64url-encoded for
 * the Gmail API `raw` field. Pure — unit-tested without the network. */
export function buildReplyMime(opts: {
  from: string;
  to: string;
  cc?: string[];
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string;
}): string {
  const subject = /^re:/i.test(opts.subject.trim())
    ? opts.subject.trim()
    : `Re: ${opts.subject.trim()}`;
  const lines = [
    `From: ${opts.from}`,
    `To: ${opts.to}`,
    ...(opts.cc?.length ? [`Cc: ${opts.cc.join(", ")}`] : []),
    `Subject: ${encodeHeader(subject)}`,
    ...(opts.inReplyTo ? [`In-Reply-To: ${opts.inReplyTo}`] : []),
    ...(opts.references ? [`References: ${opts.references}`] : []),
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(opts.body, "utf8").toString("base64").replace(/(.{76})/g, "$1\r\n"),
  ];
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
}

/** Build a forward as an RFC 2822 message: the owner's note on top, the
 * original message quoted below in Gmail's own forward format. Pure —
 * unit-tested without the network. */
export function buildForwardMime(opts: {
  from: string;
  to: string;
  subject: string;
  note: string;
  original: { from: string; date: string; subject: string; to: string; body: string };
  /** original attachments are NOT carried over — say so in the body
   * instead of letting them vanish silently */
  attachmentCount?: number;
}): string {
  const subject = /^fwd?:/i.test(opts.subject.trim())
    ? opts.subject.trim()
    : `Fwd: ${opts.subject.trim()}`;
  const o = opts.original;
  const body = [
    ...(opts.note.trim() ? [opts.note.trim(), ""] : []),
    "---------- Forwarded message ----------",
    `From: ${o.from}`,
    ...(o.date ? [`Date: ${o.date}`] : []),
    `Subject: ${o.subject}`,
    ...(o.to ? [`To: ${o.to}`] : []),
    "",
    o.body,
    ...(opts.attachmentCount
      ? ["", `[${opts.attachmentCount} attachment(s) from the original are not included — open the original email to share files]`]
      : []),
  ].join("\n");
  const lines = [
    `From: ${opts.from}`,
    `To: ${opts.to}`,
    `Subject: ${encodeHeader(subject)}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(body, "utf8").toString("base64").replace(/(.{76})/g, "$1\r\n"),
  ];
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
}

/** A 403 / insufficient-scope / revoked-grant failure means the fix is a
 * re-consent on Connections, not a retry. The classifier is shared with the
 * calendar paths in errors.ts, so a REVOKED token reads as "reconnect" too. */
function classifyGmailError(e: unknown): { error: string; needsReconnect?: boolean } {
  const failure = classifyGoogleFailure(e);
  return {
    error: failure.message,
    ...(failure.needsReconnect ? { needsReconnect: true } : {}),
  };
}

/** Outbound half of two-way sync: handling a card in the app marks the
 * Gmail thread read. Needs the gmail.modify scope — until the owner
 * re-consents this fails with needsReconnect and the caller ignores it. */
export async function markThreadRead(
  clientOrCtx: GmailClient | AdapterContext,
  threadId: string,
): Promise<{ ok: boolean; needsReconnect?: boolean; error?: string }> {
  const gmail = isAdapterContext(clientOrCtx)
    ? createOAuthGmailClient(clientOrCtx)
    : clientOrCtx;
  if (!gmail.users.threads.modify) {
    return { ok: false, error: "gmail client does not support modify" };
  }
  try {
    await gmail.users.threads.modify({
      userId: "me",
      id: threadId,
      requestBody: { removeLabelIds: ["UNREAD"] },
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, ...classifyGmailError(e) };
  }
}

/** The way back from markThreadRead, for a thread the assistant cleared by
 * itself and the owner says it should not have: unread again, so the next
 * sweep keeps its card open instead of closing it as read in Gmail. */
export async function markThreadUnread(
  clientOrCtx: GmailClient | AdapterContext,
  threadId: string,
): Promise<{ ok: boolean; needsReconnect?: boolean; error?: string }> {
  const gmail = isAdapterContext(clientOrCtx)
    ? createOAuthGmailClient(clientOrCtx)
    : clientOrCtx;
  if (!gmail.users.threads.modify) {
    return { ok: false, error: "gmail client does not support modify" };
  }
  try {
    await gmail.users.threads.modify({
      userId: "me",
      id: threadId,
      requestBody: { addLabelIds: ["UNREAD"] },
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, ...classifyGmailError(e) };
  }
}

/** Split an address header into its addresses, keeping display names.
 * Commas inside quotes or angle brackets ("Lee, Helen" <h@x.com>) are not
 * separators. Pure. */
export function splitAddressList(raw: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  let angled = false;
  for (const ch of raw) {
    if (ch === '"') quoted = !quoted;
    else if (ch === "<" && !quoted) angled = true;
    else if (ch === ">" && !quoted) angled = false;
    if (ch === "," && !quoted && !angled) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export interface ReplyRecipients {
  /** the person being answered */
  to: string;
  /** everyone else on the message: its To and Cc, minus the owner and `to` */
  cc: string[];
}

/** Who a reply goes to, the way Gmail's Reply all works: the sender (or their
 * Reply-To) in To, everyone else on the message in Cc, never the owner, no
 * one twice. On the owner's own message (an owner-only thread) it answers
 * that message's recipients instead. Pure. */
export function replyRecipients(target: gmail_v1.Schema$Message, ownerEmail: string): ReplyRecipients | null {
  const owner = ownerEmail.toLowerCase();
  const mine = isFromOwner(target, owner);
  const others = [
    ...splitAddressList(header(target, "To")),
    ...splitAddressList(header(target, "Cc")),
  ];
  const toList = mine ? others.filter((a) => fromAddress(a) !== owner) : [header(target, "Reply-To") || header(target, "From")];
  const to = toList.find(Boolean);
  if (!to) return null;
  const seen = new Set([owner, fromAddress(to)]);
  const cc: string[] = [];
  for (const a of mine ? toList.slice(1) : others) {
    const addr = fromAddress(a);
    if (!addr || seen.has(addr)) continue;
    seen.add(addr);
    cc.push(a);
  }
  return { to, cc };
}

/** The message a reply answers: the latest one someone else sent (the
 * newest overall when every message is the owner's). */
function replyTarget(messages: gmail_v1.Schema$Message[], ownerEmail: string): gmail_v1.Schema$Message {
  const owner = ownerEmail.toLowerCase();
  return [...messages].reverse().find((m) => !isFromOwner(m, owner)) ?? messages[messages.length - 1]!;
}

/** Who a reply would reach, for the screen before anything sends. */
export async function gmailReplyRecipients(
  clientOrCtx: GmailClient | AdapterContext,
  ownerEmail: string,
  threadId: string,
): Promise<{ ok: true; recipients: ReplyRecipients } | { ok: false; error: string; needsReconnect?: boolean }> {
  const gmail = isAdapterContext(clientOrCtx) ? createOAuthGmailClient(clientOrCtx) : clientOrCtx;
  try {
    const thread = (
      await gmail.users.threads.get({ userId: "me", id: threadId, format: "metadata", metadataHeaders: REPLY_HEADERS })
    ).data;
    const messages = thread.messages ?? [];
    if (!messages.length) return { ok: false, error: "Thread has no messages" };
    const r = replyRecipients(replyTarget(messages, ownerEmail), ownerEmail);
    return r ? { ok: true, recipients: r } : { ok: false, error: "Couldn't determine the recipient" };
  } catch (e) {
    return { ok: false, ...classifyGmailError(e) };
  }
}

/** Reply to the latest counterparty message in a thread (falls back to
 * the newest message when every message is the owner's). Reply all by
 * default: everyone on that message stays on the thread, as in Gmail. */
export async function sendGmailReply(
  clientOrCtx: GmailClient | AdapterContext,
  ownerEmail: string,
  threadId: string,
  body: string,
  opts: { replyAll?: boolean } = {},
): Promise<GmailSendResult> {
  if (!body.trim()) return { ok: false, error: "Empty reply" };
  const replyAll = opts.replyAll ?? true;
  const gmail = isAdapterContext(clientOrCtx)
    ? createOAuthGmailClient(clientOrCtx)
    : clientOrCtx;
  try {
    const thread = (
      await gmail.users.threads.get({
        userId: "me",
        id: threadId,
        format: "metadata",
        metadataHeaders: REPLY_HEADERS,
      })
    ).data;
    const messages = thread.messages ?? [];
    if (!messages.length) return { ok: false, error: "Thread has no messages" };
    const target = replyTarget(messages, ownerEmail);
    const recipients = replyRecipients(target, ownerEmail);
    if (!recipients) return { ok: false, error: "Couldn't determine the recipient" };
    const { to } = recipients;
    const cc = replyAll ? recipients.cc : [];
    const messageId = header(target, "Message-ID");
    const references = [header(target, "References"), messageId]
      .filter(Boolean)
      .join(" ");

    if (!gmail.users.messages?.send) {
      return { ok: false, error: "gmail client does not support sending" };
    }
    const raw = buildReplyMime({
      from: ownerEmail,
      to,
      cc,
      subject: header(target, "Subject") || "(no subject)",
      body,
      ...(messageId ? { inReplyTo: messageId } : {}),
      ...(references ? { references } : {}),
    });
    const sent = await gmail.users.messages.send({
      userId: "me",
      requestBody: { raw, threadId },
    });
    return { ok: true, id: sent.data.id ?? undefined, to, cc };
  } catch (e) {
    return { ok: false, ...classifyGmailError(e) };
  }
}

/** Count attachments (parts carrying a filename) across the MIME tree.
 * A filename alone is the signal — Gmail doesn't guarantee attachmentId
 * on every attachment part, and over-counting merely makes the "not
 * included" note appear, which is the honest direction to err. */
function countAttachments(part: gmail_v1.Schema$MessagePart | undefined): number {
  if (!part) return 0;
  let n = part.filename ? 1 : 0;
  for (const child of part.parts ?? []) n += countAttachments(child);
  return n;
}

/**
 * Forward the newest received message of a thread to `to` (a teammate —
 * the route enforces that) with the owner's note on top. Starts a NEW
 * conversation, like Gmail's own Forward. The recipient is fixed by the
 * caller from the reviewed proposal — nothing here re-derives it.
 */
export async function sendGmailForward(
  clientOrCtx: GmailClient | AdapterContext,
  ownerEmail: string,
  threadId: string,
  to: string,
  note: string,
): Promise<GmailSendResult> {
  const gmail = isAdapterContext(clientOrCtx)
    ? createOAuthGmailClient(clientOrCtx)
    : clientOrCtx;
  if (!/^[\w.+-]+@[\w.-]+\.\w+$/.test(to)) {
    return { ok: false, error: "Invalid recipient address" };
  }
  try {
    const thread = (
      await gmail.users.threads.get({ userId: "me", id: threadId, format: "full" })
    ).data;
    const messages = thread.messages ?? [];
    if (!messages.length) return { ok: false, error: "Thread has no messages" };
    // "the email I received": newest message someone else sent (fall back to
    // the newest overall for owner-only threads)
    const target = replyTarget(messages, ownerEmail);

    const body =
      extractPlainText(target.payload)
        ?.replace(/\r\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim() ?? String(target.snippet ?? "");
    if (!gmail.users.messages?.send) {
      return { ok: false, error: "gmail client does not support sending" };
    }
    const raw = buildForwardMime({
      from: ownerEmail,
      to,
      subject: header(target, "Subject") || "(no subject)",
      note,
      original: {
        from: header(target, "From"),
        date: header(target, "Date"),
        subject: header(target, "Subject") || "(no subject)",
        to: header(target, "To"),
        body,
      },
      attachmentCount: countAttachments(target.payload),
    });
    const sent = await gmail.users.messages.send({ userId: "me", requestBody: { raw } });
    return { ok: true, id: sent.data.id ?? undefined, to };
  } catch (e) {
    return { ok: false, ...classifyGmailError(e) };
  }
}
