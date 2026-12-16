import { audit, publishEvent, recordStyleExample } from "@mission-control/db";
import { loadOwnedItem, requireConnectedSource, userAdapterContext } from "@/lib/services";

/* ============================================================
 * Sending an approved email reply (/api/gmail/send): the invoice and invite
 * answers on a card. Only ever called after the owner has seen and approved
 * the exact text.
 * Errors are thrown as Responses, the convention withSession unwraps.
 * ============================================================ */


function fail(status: number, error: string, extra: Record<string, unknown> = {}): never {
  throw Response.json({ error, ...extra }, { status });
}

/** Reply in the card's Gmail thread. Reply all unless told otherwise. */
export async function sendEmailReply(
  userId: string,
  itemId: string,
  body: string,
  opts: { replyAll?: boolean } = {},
): Promise<{ to?: string; cc: string[]; id?: string }> {
  const { db, creds } = await requireConnectedSource(userId, "gmail", "Gmail not connected");
  await loadOwnedItem(db, userId, itemId, "gmail");
  const threadId = itemId.replace(/^gmail:/, "");
  const { sendGmailReply } = await import("@mission-control/adapter-gmail");
  const result = await sendGmailReply(await userAdapterContext(db, userId, creds), userId, threadId, body, {
    replyAll: opts.replyAll ?? true,
  });
  if (!result.ok) {
    if (result.needsReconnect) {
      fail(403, "Gmail needs to be reconnected to grant send permission — open Connections and reconnect.", {
        needsReconnect: true,
      });
    }
    fail(422, result.error ?? "send failed");
  }
  await Promise.all([
    audit(db, userId, "gmail.send", {
      itemId,
      to: result.to,
      cc: result.cc ?? [],
      chars: body.length,
      messageId: result.id,
    }),
    publishEvent(db, "action.executed", {
      actionId: `gmail-send:${threadId}`,
      result: { ok: true },
      externalRef: result.id,
    }),
    recordStyleExample(db, userId, "email_reply", body),
  ]);
  return { to: result.to, cc: result.cc ?? [], id: result.id };
}

/** Who a reply on this email card would reach, before anything sends. */
export async function emailRecipients(userId: string, itemId: string): Promise<{ to: string; cc: string[] }> {
  if (!itemId.startsWith("gmail:")) fail(400, "not an email card");
  const { db, creds } = await requireConnectedSource(userId, "gmail", "Gmail not connected");
  await loadOwnedItem(db, userId, itemId, "gmail");
  const { gmailReplyRecipients } = await import("@mission-control/adapter-gmail");
  const r = await gmailReplyRecipients(await userAdapterContext(db, userId, creds), userId, itemId.replace(/^gmail:/, ""));
  if (!r.ok) fail(422, r.error, r.needsReconnect ? { needsReconnect: true } : {});
  return r.recipients;
}
