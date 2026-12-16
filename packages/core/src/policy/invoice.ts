import type { CanonicalItem } from "../contracts";
import { anyIn, lower } from "../text";
import { SAFE_NOISE_SENDERS } from "./auto-read-words";

/* ---------- money decisions the owner personally owes ----------
 *
 * The owner approves contractor and vendor invoices by replying in the thread.
 * Without this rule such mail can be cleared unseen: an invoice from an unknown
 * address scores 15 = P2, which the aged-out path marks read a day later, and a
 * bill from an automated billing sender goes out through the verdict-auto path.
 * An invoice nobody saw is a contractor unpaid and a vendor chasing.
 *
 * The rule has three parts, because a never-clear veto that fires on ordinary
 * billing noise pins that noise unread forever — the limbo this whole path
 * exists to prevent. So: the mail is ABOUT money, AND a decision is owed, AND
 * it is not the confirmation of something already settled.
 */

/** The subject matter is money moving. */
const MONEY_WORDS = [
  "invoice", "invoicing", "inv-", "payout", "reimburs", "expense",
  "payment", "wire transfer", "bank transfer", "proforma", "purchase order",
  "remittance",
];

/** A decision is owed, and by the owner rather than the sender.
 *
 * Every entry is phrase-shaped on purpose. Bare verb stems such as "declined"
 * and "rejected" would pin routine reports unread forever, because "Sessions
 * declined 7% … Payment method: Visa" and "Payment total $7,250. Two refunds
 * were rejected by the fraud filter" carry a money word too. So the negative
 * decisions are anchored to the money noun instead. */
const DECISION_WORDS = [
  // asked of the owner outright
  "please approve", "for your approval", "awaiting approval", "needs approval",
  "pending approval", "approve and process", "please review and approve",
  "requires your approval", "approval required", "approval needed",
  "approve the invoice", "approve this invoice", "approve the payment",
  "approve and pay",
  // "awaiting your" alone fires on "3 invitees are awaiting your confirmation",
  // and "sign off" is a substring of "design office" and "assign offers" —
  // anyIn has no word boundaries (see text.ts)
  "awaiting your approval", "awaiting your sign-off", "awaiting your payment",
  "invoice is awaiting", "needs sign-off", "sign-off required",
  // pay it
  "kindly clear", "please clear", "clear the invoice", "please process",
  "please pay", "pay this invoice", "please settle", "please remit",
  "remit payment",
  // money owed and not yet moved. "outstanding invoice(s)" is deliberately
  // absent: accounting tools lead their weekly summaries with "you have 4
  // outstanding invoices totalling $9,870", which is a digest, not a decision.
  "overdue", "is past due", "days past due", "invoice is unpaid",
  "remains unpaid", "payment due", "due for payment", "amount due",
  "balance due",
  // the answer went the other way. Anchored to the money noun AND past-tense,
  // because the imperative "approve or reject the invoice" is how spend tools
  // advertise their approval feature.
  "disapprov", "invoice was not approved", "invoice rejected",
  "rejected the invoice", "rejected your invoice", "invoice was rejected",
  "invoice declined", "declined the invoice", "invoice was declined",
  // parked until the owner decides: "please hold this invoice, alex will
  // decide by thursday"
  "hold this invoice", "hold the invoice", "hold payment", "invoice on hold",
  "payment on hold",
  // queried, which is still a decision (approve the corrected figure, or park it)
  "disputing", "disputed invoice", "dispute the invoice", "dispute this invoice",
  "invoice discrepancy", "discrepancy in the", "payment discrepancy",
  "amount is wrong", "wrong amount", "incorrect amount",
  // the sender is chasing the owner: "I'm following up on the final invoice I
  // submitted on Thursday"
  "following up on the", "chasing the invoice", "chasing payment",
];

/** Someone SENT the owner an invoice. There is no "please approve" anywhere in
 * it, because between colleagues there does not need to be: the act of
 * submitting it is the ask. The whole body can be one spreadsheet link, or
 * "Please find attached my invoice for August". */
const SUBMISSION_WORDS = [
  "my invoice", "my final invoice", "attached my invoice", "please find attached",
  "here is my invoice", "here's my invoice", "submitted my invoice",
  "invoice payment request", "invoice attached", "attached is my",
];

/** A subject that IS an invoice ("Invoice August 1-31 Jordan Keller", "Invoice
 * Payment Request: …", "Invoice 7C1D from Globex"), as opposed to a subject that
 * merely mentions one ("Your receipt for invoice 7C1D", "Upcoming invoice for
 * Acme"). A vendor's billing notice puts something else first; a person sending
 * their invoice leads with the word. */
const INVOICE_SUBJECT_RE = /^\s*(?:re:\s*|fwd:\s*)*invoice\b/i;

/** Already settled: a receipt, a confirmation, an auto-charge notice, a preview
 * of a charge that will happen by itself. Any of these and there is no decision
 * left to make, so ordinary handling applies and the mail stays clearable.
 * Checked LAST so it can veto the veto. */
const SETTLED_WORDS = [
  "receipt", "payment received", "payment succeeded", "payment successful",
  "thanks for your payment", "thank you for your payment", "paid in full",
  "has been paid", "invoice paid", "successfully charged", "no action is needed",
  "no action required", "will be charged automatically", "automatically charged",
  "payment confirmation", "payment processed", "is processed",
  "payment was completed", "payment completed", "received your payment",
  "payment was sent", "transfer complete", "invoice closed",
  "no payment is due", "no action needed", "no action from you",
  // the decision was already made: the owner's own approval, echoed back
  "you approved", "approval was recorded", "approval complete",
  // a SaaS announcing what it is about to charge by itself
  "upcoming invoice", "automatically deducted", "autopay",
];

/**
 * Does this email carry a money decision the owner still owes? Returns the
 * reason for the audit trail, or null.
 *
 * Exported because the CARD uses the same predicate to offer the reply buttons.
 * One definition: the policy and the UI can never disagree about what an
 * invoice is.
 */
export function invoiceDecision(item: CanonicalItem): string | null {
  if (item.source !== "gmail") return null;
  /* Not from a notification bot. A Slack digest email quoting "@alex can you
   * approve this invoice" would otherwise become unclearable and sit unread
   * forever, while the message itself already reaches the owner through the
   * Slack lane. The bizdev veto in never-clear.ts has the same trap and the
   * same answer: the relay is not the request. */
  if (anyIn(lower(item.from.name + " " + (item.from.email ?? "")), SAFE_NOISE_SENDERS)) {
    return null;
  }
  const text = lower(item.title + " " + (item.body.snippet ?? ""));
  if (!anyIn(text, MONEY_WORDS)) return null;
  // a decision that was asked for, or an invoice simply handed over
  const asked = anyIn(text, DECISION_WORDS);
  const submitted = INVOICE_SUBJECT_RE.test(item.title) || anyIn(text, SUBMISSION_WORDS);
  if (!asked && !submitted) return null;
  if (anyIn(text, SETTLED_WORDS)) return null;
  return "invoice awaiting your decision";
}
