import { linearMeta, type CanonicalItem, type RuleSet } from "../contracts";
import { anyIn, extractEmail, lower } from "../text";

/** Linear notification kinds that exist because someone put this person's name
 * on something: an @mention, or work assigned to them. Linear does not send
 * these unless the person was named, which is why a mute must not eat them. */
const ADDRESSED_WEIGHTS = new Set(["mention", "assign"]);

/**
 * Cards whose "Not relevant" must NOT teach a sender mute, and which a mute
 * must never silence:
 *
 *  - Linear work that exists because it needs THIS person (triage, assigned).
 *    Otherwise one muted colleague who files most tickets hides the whole
 *    triage queue.
 *  - Anything Linear addressed to the owner BY NAME. A mute is a statement
 *    about a person's NOISE ("stop showing me Dana's ticket chatter"), never
 *    about being spoken to.
 *
 * One definition, because both the scorer and the card builder need the same
 * answer.
 */
export function isMuteImmune(item: CanonicalItem): boolean {
  if (item.source !== "linear") return false;
  if (item.kind === "issue_triage" || item.kind === "issue_mine") return true;
  return ADDRESSED_WEIGHTS.has(linearMeta(item).notifWeight ?? "");
}

/** The text a VIP / teammate entry may match for this sender. A relay wears
 * the person's display name over a bot address — "Dane Foley (via Google
 * Drive) <drive-shares-dm-noreply@google.com>", "Helen Lee (Figma)
 * <comments-…@email.figma.com>" — and the content already reaches the owner
 * through the document or the design file. For a relay (an automated sender,
 * or a display name carrying "via" / a parenthesised service) only the
 * ADDRESS may name the person; for a human sender the name counts too. */
export function personSubject(item: CanonicalItem, rules: RuleSet): string {
  const name = item.from.name ?? "";
  const email = lower(item.from.email ?? "");
  const from = lower(name + " " + email);
  const automatedSender = !!(anyIn(from, rules.autoSenders) || anyIn(lower(item.title), rules.autoSubjects));
  // "(via Google Drive)" is a relay; "(she/her)" or "(Acme)" is a person
  const relayName = /\bvia\b/i.test(name);
  return automatedSender || relayName ? email : from;
}

export function muteKey(item: CanonicalItem): string {
  const em = item.from.email ?? extractEmail(item.from.name);
  return item.source + "|" + lower(em ?? item.from.name).trim();
}
