/* ---------- auto-read eligibility ----------
 * Which AUTO-pile Gmail items are safe to silently mark read + resolve in the
 * real inbox.
 *
 * DESIGN: positive identification, not "everything automated minus a denylist".
 * A generic no-reply@ sends BOTH routine noise AND critical mail (a bank sends
 * fraud alerts, Stripe sends bank-account changes, OpenAI sends login codes,
 * all from no-reply), and a denylist can never enumerate every "this needs you"
 * phrasing. So an email is only marked read
 * when we can NAME it as safe: a calendar RSVP, a pure-notification/bulk sender,
 * or a receipt/renewal/newsletter subject. Anything from a generic no-reply
 * that we can't positively classify stays UNREAD + recoverable in the AUTO pile.
 */

/** Calendar RSVP echoes: a calendar bot relaying that someone accepted,
 * declined, or marked tentative an invitation. Pure FYI with zero security
 * surface. Google stamps these "from" the responder — often a teammate — so a
 * VIP/team sender guard would otherwise wrongly pin them unread. Safe regardless
 * of who responded. A match needs BOTH a subject prefix AND a calendar-body
 * marker, so a human email merely titled "Accepted: your proposal" is not
 * mistaken for a calendar notice. */
export const CALENDAR_RSVP_SUBJECTS = ["accepted:", "declined:", "tentatively accepted"];
// The Google-calendar-bot phrase "<name> has accepted/declined/replied … to THIS
// INVITATION". Deliberately specific: "google meet" / "join by phone" alone also
// appear in real business email (e.g. a vendor "Accepted: proposal … Google Meet
// Thursday … wire the deposit"), which must NOT be mistaken for an RSVP.
export const CALENDAR_RSVP_MARKERS = ["this invitation"];

/** Senders that ONLY ever send FYI noise — notification bots and bulk/marketing
 * ESPs. A generic "noreply"/"no-reply" is deliberately ABSENT: banks, Stripe,
 * OpenAI and DocuSign all send account-critical mail from noreply, so noreply
 * alone can never justify silently marking read. */
export const SAFE_NOISE_SENDERS = [
  // named notification bots that send ONLY redundant FYI (the content lives in
  // Slack / the meeting doc), never account-critical or action-required mail.
  // Deliberately NOT here: "calendar-notification" (also sends NEW invites that
  // need an RSVP), or any deliverability or uptime MONITOR (its alerts are the
  // actionable core of the product).
  "notification@slack", "gemini-notes@", "meetings-noreply@",
  // broadcast-only local-parts (never used for auth/billing/two-way business).
  // NOT "marketing@": that is a two-way ROLE alias vendors and agencies send
  // from (e.g. a print shop mailing a proof for approval);
  // NOT "updates@" / "@send." — product portals use those for actionable digests.
  // Bulk mail from any of those still auto-reads via a "newsletter" subject.
  "newsletter@", "digest@",
];

/** Subjects that positively mark an email as safe FYI noise regardless of sender
 * (receipts, renewal reminders, newsletters). Deliberately excludes "welcome to"
 * and "notes:" (onboarding/recap mail is frequently action-required) and
 * "billing summary" / "updated invitation" (can front dunning or a moved
 * meeting). Anything not here from a generic sender stays unread. */
export const SAFE_NOISE_SUBJECTS = [
  // NOT "free usage complete" — that is a service-degradation notice ("API calls
  // will now return errors until you upgrade") for tools the team depends on.
  "your receipt", "receipt from", "subscription will renew", "has been recharged",
  "newsletter",
];

/** Tight security/action BACKSTOP: unambiguous phrases that would never appear
 * in legit receipt/renewal/newsletter/RSVP noise. Kept deliberately small (a
 * bigger list caused false blocks: "locked" in "unlocked", "review and" in
 * "Design Review and Critique", "your code" in a promo). The positive allowlist
 * above is the real gate; this only stops a safe-looking sender/subject that is
 * actually an auth/security/action email. Matched against title+snippet. */
export const NO_AUTO_READ_SUBJECTS = [
  // auth / credentials / codes
  "verification code", "security code", "one-time code", "login code", "access code",
  "2fa", "two-factor", "passcode", "verify your", "verify it's you",
  "reset your password", "your password", "authenticator", "confirm your email",
  // account security / takeover
  "sign-in", "sign in", "new device", "was this you", "wasn't you", "weren't you",
  "if you didn't", "unauthorized", "suspicious", "unusual activity",
  "security alert", "security warning",
  // account state / explicit action
  "suspended", "on hold", "deactivat", "fraud", "chargeback", "payment failed",
  "payment declined", "action required", "action needed",
  // signatures
  "docusign", "please sign", "e-signature", "signature required", "for your signature",
];
