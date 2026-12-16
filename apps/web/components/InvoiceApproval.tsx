"use client";

import { useState } from "react";
import type { FeedCard } from "@/lib/types";
import { api } from "@/lib/api-client";
import EmailRecipients, { sentLabel } from "./EmailRecipients";

/* ============================================================
 * The invoice decision, answered on the card.
 *
 * Approving an invoice is usually a one-word reply into the thread:
 * "Approved." So the card offers exactly that, plus the two other
 * common answers (hold it, or ask a question), with the text visible
 * before anything leaves the mailbox.
 *
 * On the send rule: nothing here fires on its own. The tap IS the
 * approval, which is why the button carries the literal words that
 * will be sent rather than a label like "Approve". A reply whose
 * text was never shown is not a reply anyone authorised.
 * ============================================================ */

/** The three answers, in plain wording. "Approved." is first
 * because it is what most invoices get. */
const ANSWERS = [
  { key: "approve", label: "Reply “Approved.”", body: "Approved.", done: true },
  {
    key: "hold",
    label: "Reply “Holding this for now.”",
    body: "Holding this for now — I'll come back to you on it.",
    done: false,
  },
  {
    key: "query",
    label: "Reply “Can you break this down?”",
    body: "Can you break this down before I approve it?",
    done: false,
  },
] as const;

export default function InvoiceApproval({
  c,
  onToast,
  onHandled,
}: {
  c: FeedCard;
  onToast: (m: string) => void;
  /** the implicit-done convention: answering the invoice completes the card,
   * the same way saving a routing or sending an RSVP does */
  onHandled: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [replyAll, setReplyAll] = useState(true);

  const send = async (answer: (typeof ANSWERS)[number]) => {
    setBusy(answer.key);
    try {
      const j = await api<{ to?: string; cc?: string[] }>("/api/gmail/send", {
        body: { itemId: c.id, body: answer.body, replyAll },
        fallback: "Send failed",
      });
      setSent(answer.key);
      onToast(`${sentLabel(j)}: “${answer.body}”`);
      // only an approval closes the card — a hold or a question means the
      // invoice is still open and still yours to come back to
      if (answer.done) onHandled();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Send failed");
    } finally {
      setBusy(null);
    }
  };

  if (sent) {
    const answer = ANSWERS.find((a) => a.key === sent);
    return (
      <div className="flowsec invoicesec">
        <div className="flowlabel">Invoice</div>
        <div className="hint">Sent: “{answer?.body}”</div>
      </div>
    );
  }

  return (
    <div className="flowsec invoicesec">
      <div className="flowlabel">This invoice is waiting on you</div>
      <EmailRecipients itemId={c.id} replyAll={replyAll} onToggle={() => setReplyAll((v) => !v)} />
      <div className="invoicerow">
        {ANSWERS.map((a) => (
          <button
            key={a.key}
            className={a.key === "approve" ? "primary small" : "small"}
            disabled={!!busy}
            onClick={() => void send(a)}
            title={`Replies in this thread with: ${a.body}`}
          >
            {busy === a.key ? "Sending…" : a.label}
          </button>
        ))}
      </div>
      <div className="hint">
        Sends as a reply in this thread. Nothing goes out until you press one.
      </div>
    </div>
  );
}
