import type { gmail_v1 } from "@googleapis/gmail";
import sanitizeHtml from "sanitize-html";
import {
  MsgSchema,
  lower,
  type AdapterContext,
  type Msg,
} from "@mission-control/core";
import { createOAuthGmailClient, type GmailClient } from "./client";
import { normalizeError } from "./errors";
import { header, isOwnerAddress, msgTs } from "./map";

const BODY_CAP = 2500;
/** an HTML body larger than this is dropped (the text fallback shows instead)
 * rather than truncated — cutting markup mid-tag renders garbage */
const HTML_CAP = 400_000;
/** total html across the WHOLE thread (post-sanitize, cid images inlined).
 * The /full response ships every message in one JSON body and the platform
 * caps function responses around 4.5MB — without a thread-level budget a
 * sender could stack big bodies in their own thread until the panel dies. Once
 * the budget is spent, later messages keep their text bubble. */
const THREAD_HTML_BUDGET = 3_000_000;
/** an inline (cid:) image bigger than this stays a broken ref instead of a
 * data: URI — base64 inflates it ~1.37x straight into the response budget */
const CID_IMAGE_CAP = 1_500_000;

export function decodeBase64Url(data: string): string {
  return Buffer.from(data, "base64url").toString("utf8");
}

/** Depth-first walk of the MIME tree for the first body of the given type. */
function extractFirstBody(
  part: gmail_v1.Schema$MessagePart | undefined,
  mime: string,
): string | undefined {
  if (!part) return undefined;
  if (lower(part.mimeType) === mime && part.body?.data) {
    return decodeBase64Url(part.body.data);
  }
  for (const child of part.parts ?? []) {
    const found = extractFirstBody(child, mime);
    if (found !== undefined) return found;
  }
  return undefined;
}

export function extractPlainText(
  part: gmail_v1.Schema$MessagePart | undefined,
): string | undefined {
  return extractFirstBody(part, "text/plain");
}

/** The text/html body — the designed version of the email the card renders. */
export function extractHtml(
  part: gmail_v1.Schema$MessagePart | undefined,
): string | undefined {
  return extractFirstBody(part, "text/html");
}

/* ============================================================
 * Sanitizing. A real parser (sanitize-html), not regexes: a regex chain
 * (a) deletes <form>-wrapped newsletters WITH their entire visible content,
 * (b) mangles innocent body text like "online=deals" via the bare-handler
 * pattern, and (c) lets whitespace-bearing script URLs through. A parser has
 * none of these failure classes.
 *
 * DEFENSE-IN-DEPTH ONLY: the card renders the result inside a sandboxed
 * iframe with scripts disabled, which is the actual security boundary — this
 * pass makes the payload inert even if it is ever rendered somewhere less
 * careful.
 * ============================================================ */

/** Layout vocabulary emails are actually built from. No script/iframe/object/
 * embed, no form controls (a phishing form must not be submittable from the
 * card — sanitize-html drops the tags but KEEPS their visible children), no
 * meta/link/base head plumbing (the card injects its own). <style> stays:
 * designed emails carry their layout there, and CSS cannot execute in the
 * sandboxed frame. */
const EMAIL_TAGS = [
  "a", "abbr", "address", "article", "aside", "b", "bdi", "bdo", "big",
  "blockquote", "br", "caption", "center", "cite", "code", "col", "colgroup",
  "dd", "del", "details", "div", "dl", "dt", "em", "figcaption", "figure",
  "font", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "i",
  "img", "ins", "kbd", "li", "main", "mark", "nav", "ol", "p", "picture",
  "pre", "q", "s", "samp", "section", "small", "source", "span", "strike",
  "strong", "style", "sub", "summary", "sup", "table", "tbody", "td", "tfoot",
  "th", "thead", "time", "tr", "u", "ul", "wbr",
];

export function sanitizeEmailHtml(html: string): string {
  return (
    sanitizeHtml(html, {
      allowedTags: EMAIL_TAGS,
      allowedAttributes: {
        "*": [
          "style", "class", "id", "dir", "lang", "title", "align", "valign",
          "width", "height", "border", "cellpadding", "cellspacing", "bgcolor",
          "background", "color", "face", "size", "role", "aria-hidden",
        ],
        a: ["href", "name", "target", "rel"],
        img: ["src", "srcset", "alt"],
        source: ["srcset", "media", "type"],
        time: ["datetime"],
      },
      allowedSchemes: ["http", "https", "mailto", "tel"],
      // data: for inlined cid images; cid: survives only when the attachment
      // fetch failed (a broken ref beats losing the surrounding layout)
      allowedSchemesByTag: { img: ["http", "https", "data", "cid"] },
      // no "cite": no allowedAttributes entry permits a cite attribute on any
      // tag, so there is never one to scheme-check
      allowedSchemesAppliedToAttributes: ["href", "src", "srcset", "background"],
      // <style> is on the allowlist above; scripts cannot run in the frame
      allowVulnerableTags: true,
      // keep style="" attributes verbatim instead of parsing them
      parseStyleAttributes: false,
    })
      // data: is allowed on img for the inlined cid images — but only IMAGE
      // payloads; sanitize-html normalizes attributes to double quotes, so a
      // post-pass on its output is reliable
      .replace(/\s(src|srcset)="data:(?!image\/(png|jpe?g|gif|webp|bmp|avif))[^"]*"/gi, "")
  );
}

/* ============================================================
 * Inline (cid:) images. A screenshot pasted into Gmail compose or a signature
 * logo arrives as a multipart/related attachment referenced by
 * <img src="cid:xyz"> — a scheme no browser can fetch, so without resolution
 * the rendered email shows a broken icon exactly where its content is.
 * ============================================================ */

function partHeader(part: gmail_v1.Schema$MessagePart, name: string): string | undefined {
  const found = (part.headers ?? []).find((h) => lower(h.name) === lower(name));
  return found?.value ?? undefined;
}

interface CidRef {
  attachmentId: string;
  mime: string;
  size: number;
}

/** Map Content-ID (without the <>) -> attachment part, across the MIME tree. */
export function collectCidParts(
  part: gmail_v1.Schema$MessagePart | undefined,
  map: Map<string, CidRef> = new Map(),
): Map<string, CidRef> {
  if (!part) return map;
  const cid = partHeader(part, "Content-ID")?.replace(/^<|>$/g, "");
  const mime = lower(part.mimeType) ?? "";
  if (cid && part.body?.attachmentId && mime.startsWith("image/")) {
    map.set(cid, {
      attachmentId: part.body.attachmentId,
      mime,
      size: part.body.size ?? 0,
    });
  }
  for (const child of part.parts ?? []) collectCidParts(child, map);
  return map;
}

/** Replace cid: references with data: URIs fetched from the message's own
 * attachment parts. Failures leave the ref alone — a broken image beats
 * dropping the whole designed body. */
async function inlineCidImages(
  gmail: GmailClient,
  messageId: string,
  payload: gmail_v1.Schema$MessagePart | undefined,
  html: string,
): Promise<string> {
  if (!html.includes("cid:")) return html;
  const attachments = gmail.users.messages?.attachments;
  if (!attachments?.get) return html;
  const parts = collectCidParts(payload);
  if (!parts.size) return html;

  const referenced = [...new Set([...html.matchAll(/cid:([^"'\s>)]+)/g)].map((m) => m[1]!))];
  // independent fetches — serial round-trips would make an N-image email pay
  // N latencies on the user-facing panel load
  const resolved = await Promise.all(
    referenced.map(async (cid): Promise<[string, string] | null> => {
      const ref = parts.get(cid);
      if (!ref || ref.size > CID_IMAGE_CAP) return null;
      try {
        const att = await attachments.get({ userId: "me", messageId, id: ref.attachmentId });
        const data = att.data.data;
        if (!data) return null;
        // Gmail ships base64url; data: URIs want standard base64
        const b64 = Buffer.from(data, "base64url").toString("base64");
        return [cid, `data:${ref.mime};base64,${b64}`];
      } catch {
        return null; /* attachment gone or fetch failed — keep the cid: ref */
      }
    }),
  );
  let out = html;
  for (const hit of resolved) {
    if (hit) out = out.split("cid:" + hit[0]).join(hit[1]);
  }
  return out;
}

function isClient(x: AdapterContext | GmailClient): x is GmailClient {
  return typeof x === "object" && x !== null && "users" in x;
}

/** A thread message for the "Full email" panel: the plaintext (always) plus
 * the sanitized HTML body when the email has one, so the card can render the
 * designed version instead of a text shadow of it. */
export type FullMsg = Msg & { html?: string };

/** Fetch a thread with format "full" and return decoded messages — plaintext
 * plus the sanitized HTML body (cid images inlined) when present.
 * Accepts either an AdapterContext (builds the OAuth client) or an injected
 * GmailClient (tests / callers that already hold one; pass ownerEmail then).
 * Powers the web app's in-card "Full email" panel. */
export async function fetchFullThread(
  ctxOrClient: AdapterContext | GmailClient,
  threadId: string,
  ownerEmail?: string,
): Promise<FullMsg[]> {
  const gmail = isClient(ctxOrClient) ? ctxOrClient : createOAuthGmailClient(ctxOrClient);
  const owner = lower(
    ownerEmail ?? (isClient(ctxOrClient) ? "" : ctxOrClient.config.owner.email),
  );
  let thread: gmail_v1.Schema$Thread;
  try {
    thread = (await gmail.users.threads.get({ userId: "me", id: threadId, format: "full" }))
      .data;
  } catch (err) {
    normalizeError(err);
  }
  const msgs = [...(thread.messages ?? [])].sort((a, b) => msgTs(a) - msgTs(b));
  let htmlBudget = THREAD_HTML_BUDGET;
  const out: FullMsg[] = [];
  for (const m of msgs) {
    const from = header(m, "From") ?? "?";
    const raw = extractPlainText(m.payload) ?? String(m.snippet ?? "");
    const text = raw
      .replace(/\r\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
      .slice(0, BODY_CAP);
    let html: string | undefined;
    const rawHtml = extractHtml(m.payload);
    if (rawHtml && rawHtml.length <= HTML_CAP && m.id) {
      const inlined = await inlineCidImages(gmail, m.id, m.payload, rawHtml);
      const clean = sanitizeEmailHtml(inlined).trim();
      if (clean && clean.length <= htmlBudget) {
        html = clean;
        htmlBudget -= clean.length;
      }
    }
    const parsed = MsgSchema.parse({
      from,
      // one hardened check for every path (see map.ts): a display name that
      // looks like the owner's address must not make a message read as theirs
      me: isOwnerAddress(from, owner),
      ts: msgTs(m),
      text,
    });
    out.push(html ? { ...parsed, html } : parsed);
  }
  return out;
}
