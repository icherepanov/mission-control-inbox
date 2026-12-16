import type { gmail_v1 } from "@googleapis/gmail";
import {
  CanonicalItemSchema,
  contentHash,
  extractEmail,
  lower,
  type AdapterContext,
  type CanonicalItem,
  type Msg,
} from "@mission-control/core";

/* ============================================================
 * Pure mapping: Gmail API thread payloads -> CanonicalItem.
 * Contract tests run fixtures through these functions.
 * ============================================================ */

export function header(
  msg: gmail_v1.Schema$Message | undefined,
  name: string,
): string | undefined {
  const found = (msg?.payload?.headers ?? []).find((h) => lower(h.name) === lower(name));
  return found?.value ?? undefined;
}

/**
 * The address a From header really sends from. The angle-bracket form wins:
 * `From: "alex@acme.example" <evil@attacker.com>` scans first-email-wins to the
 * owner's address, which would attribute the attacker's email to the owner on
 * the card, in the mute key, and in every list match (VIP, team).
 */
export function fromAddress(raw: string | undefined): string | undefined {
  const s = String(raw ?? "").trim();
  const angled = s.match(/<([^>]*)>\s*$/)?.[1]?.trim();
  const addr = angled || extractEmail(s);
  return addr ? lower(addr) : undefined;
}

/** parse '"Nora Blake" <nora@pixelhub.example>' -> { name, email } */
export function parseSender(raw: string | undefined): { name: string; email?: string } {
  const s = String(raw ?? "").trim();
  const email = fromAddress(s);
  let name = s
    .replace(/<[^>]*>/g, "")
    .replace(/"/g, "")
    .trim();
  if (!name && email) name = email;
  if (!name) name = "?";
  return email ? { name, email } : { name };
}

/** message timestamp: Date header first, internalDate fallback */
export function msgTs(m: gmail_v1.Schema$Message): number {
  const d = header(m, "Date");
  if (d) {
    const parsed = Date.parse(d);
    if (Number.isFinite(parsed)) return parsed;
  }
  const internal = Number(m.internalDate);
  return Number.isFinite(internal) && internal > 0 ? internal : 0;
}

/** thread is "unhandled" while any message carries the UNREAD label */
export function threadIsUnread(t: gmail_v1.Schema$Thread): boolean {
  return (t.messages ?? []).some((m) => (m.labelIds ?? []).includes("UNREAD"));
}

/**
 * Was this message sent BY the owner? The ANGLE-BRACKET address is
 * authoritative: `From: "alex@acme.example" <evil@attacker.com>` parses to the
 * attacker under a first-email-wins scan, and a message wrongly marked as the
 * owner's own is skipped when picking the card's sender, rendered as "Me", and
 * handed to the model labelled with the owner's name — so the attacker's words
 * arrive in the brief as something the owner wrote.
 *
 * The one check for every path: full.ts and send.ts use it too.
 */
export function isOwnerAddress(from: string | undefined, ownerEmail: string): boolean {
  const owner = lower(ownerEmail ?? "").trim();
  if (!owner) return false;
  const addr = fromAddress(from);
  return !!addr && addr === owner;
}

function senderIsOwner(m: gmail_v1.Schema$Message, ownerEmail: string): boolean {
  return isOwnerAddress(header(m, "From") ?? "", ownerEmail);
}

/**
 * The link that opens a thread in Gmail — what a card means by "read the email".
 *
 * Addressed by MAILBOX via `?authuser=<email>`: the /u/N/ slot is an index into
 * the Google accounts a browser has signed in, so with a personal account
 * sitting first, a /u/0/ link opens the wrong mailbox and Gmail reports the
 * thread as missing.
 *
 * NOT `/mail/u/<email>/`: Gmail's u/ slot does not accept an address, and
 * answers one with a bare "Temporary Error" page. The authuser PARAMETER
 * resolves the account and redirects to the right /u/N/ with the thread open.
 *
 * `#all/` rather than `#inbox/`: the thread still opens after it has been
 * archived, which is exactly what the app does to mail it clears.
 */
export function gmailThreadUrl(ownerEmail: string, threadId: string): string {
  const account = ownerEmail.includes("@") ? `?authuser=${encodeURIComponent(ownerEmail)}` : "";
  return `https://mail.google.com/mail/${account}#all/${threadId}`;
}

/** Map one threads.get(metadata) payload to a CanonicalItem.
 * Returns null for fully-read (handled) or empty threads. */
export function mapGmailThread(
  t: gmail_v1.Schema$Thread,
  ctx: AdapterContext,
  /** hasIcs: the thread carries a calendar attachment (meeting invite,
   * update or RSVP echo). Detected by a Gmail search, not by the subject
   * line — an Outlook invite's subject is just the meeting title, and a
   * Google one is written in the organizer's language. */
  opts: { hasIcs?: boolean } = {},
): CanonicalItem | null {
  if (!t.id) return null;
  const msgs = [...(t.messages ?? [])].sort((a, b) => msgTs(a) - msgTs(b));
  if (msgs.length === 0) return null;
  if (!threadIsUnread(t)) return null;

  const owner = ctx.config.owner.email;
  const last = msgs[msgs.length - 1]!;
  const lastNonOwner = [...msgs].reverse().find((m) => !senderIsOwner(m, owner)) ?? last;

  const subject = msgs.map((m) => header(m, "Subject")).find((s) => s && s.trim());
  const title = subject?.trim() || "(no subject)";
  const ts = msgTs(lastNonOwner);
  const firstTs = msgs.length > 1 ? msgTs(msgs[0]!) : undefined;
  const snippet = String(lastNonOwner.snippet ?? t.snippet ?? "").trim();

  const thread: Msg[] = msgs.map((m) => ({
    from: header(m, "From") ?? "?",
    me: senderIsOwner(m, owner),
    ts: msgTs(m),
    text: String(m.snippet ?? "").trim(),
  }));

  const participants = [
    ...new Set(
      msgs
        .map((m) => {
          const s = parseSender(header(m, "From"));
          return s.email ?? s.name;
        })
        .filter((p) => p && p !== "?"),
    ),
  ];

  const labels = [...new Set(msgs.flatMap((m) => m.labelIds ?? []))];

  const item: CanonicalItem = {
    id: `gmail:${t.id}`,
    userId: ctx.userId,
    source: "gmail",
    kind: "thread",
    title,
    from: parseSender(header(lastNonOwner, "From")),
    ...(participants.length ? { participants } : {}),
    ts,
    ...(firstTs !== undefined ? { firstTs } : {}),
    body: { snippet, thread },
    urls: { canonical: gmailThreadUrl(owner, t.id), related: [] },
    sourceMeta: {
      count: msgs.length,
      labels,
      ...(opts.hasIcs ? { hasIcs: true } : {}),
      // A row is rewritten only when its contentHash or its sourceMeta changed,
      // and a new url format changes neither: bump this marker with the format,
      // or stored threads keep the old link. Same trick the Slack adapter uses
      // for filesV.
      linkV: 2,
    },
    contentHash: contentHash(title + snippet + String(ts)),
  };
  return CanonicalItemSchema.parse(item);
}
