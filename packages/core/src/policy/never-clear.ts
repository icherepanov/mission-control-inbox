import type { CanonicalItem, RuleSet } from "../contracts";
import { anyIn, lower, personIn } from "../text";
import { NO_AUTO_READ_SUBJECTS } from "./auto-read-words";
import { invoiceDecision } from "./invoice";
import { personSubject } from "./sender";

/** The deterministic NEVER-CLEAR floor: the reason this email must not be
 * silently marked read, or null when no guard objects. These vetoes outrank
 * every allowlist and every model verdict — a login code, an invoice, a
 * fraud alert, a signature request, or anything from a VIP / teammate /
 * bizdev counterpart always reaches the owner. */
export function gmailClearVeto(item: CanonicalItem, rules: RuleSet): string | null {
  const title = lower(item.title);
  const subject = lower(item.title + " " + (item.body.snippet ?? ""));
  const from = lower(item.from.name + " " + (item.from.email ?? ""));
  /* The backstop is a substring test, so "no action needed" would match the
   * "action needed" guard and pin an email whose whole point is that nothing is
   * needed. Drop the negated phrase before testing — only
   * that exact phrase, so a real "action required" elsewhere still counts. */
  const backstopText = subject.replace(/\bno action (?:is )?(?:needed|required)\b/g, " ");
  if (anyIn(backstopText, NO_AUTO_READ_SUBJECTS)) return "security/action backstop";
  // before the VIP/team guards, so the audit trail names the real reason: "an
  // invoice is waiting on you", not "the sender is a teammate"
  const invoice = invoiceDecision(item);
  if (invoice) return invoice;
  // A meeting invitation is an open question addressed to the owner: yes, no,
  // or another time. The RSVP-echo allowlist above already cleared "Accepted:
  // …" notices before this point, so what reaches here is a real invite (or a
  // reschedule) and no AI verdict may mark it read on the owner's behalf.
  if (item.sourceMeta.hasIcs === true) return "calendar invite awaiting an answer";
  /* VIP / teammate: the PERSON, not a relay wearing their name. Google Drive
   * mails "Dane Foley (via Google Drive) <drive-shares-dm-noreply@google.com>",
   * Figma mails "Helen Lee (Figma) <comments-…@email.figma.com>": the display
   * name is the teammate's, the sender is a notification bot, and the content
   * already reaches the owner through the document or the design file. Matching
   * those names here would keep every Drive share and every Figma comment
   * unread forever. For an automated sender only the ADDRESS may name the person;
   * for a human sender the name still counts. Word-boundary matching either
   * way — "max" is not "maxmail@bulkmail.example". */
  const who = personSubject(item, rules);
  if (personIn(who, rules.vips)) return "VIP sender";
  if (personIn(who, rules.team)) return "teammate";
  // sender or SUBJECT only, deliberately: a Slack email digest quoting a
  // "Vela" channel message in its body would otherwise become unclearable and
  // sit unread forever, which is the limbo this whole path exists to prevent.
  // (The body's bizdev word still buys +15 in the score, so the email makes a
  // P1 card and never reaches the clearing gate anyway.)
  if (personIn(from, rules.bizdevKeywords) || personIn(title, rules.bizdevKeywords)) return "bizdev";
  if (anyIn(subject, rules.securityKeywords)) return "security keywords";
  return null;
}
