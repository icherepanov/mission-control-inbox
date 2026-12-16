/* ============================================================
 * Proposals: what the assistant would do with a card, and why.
 *
 * Every card gets exactly one proposal. It either lands in "me" — something
 * only the owner can do (answer a person, make a call) — or in "approve": the
 * assistant has a plan (route, backlog, cancel, clear) and waits for one key.
 * Each proposal names the rule that produced it; agreement is measured per
 * rule and shown on the Assistant page. Nothing runs without the owner's key.
 *
 * Who takes which kind of ticket is the company's own knowledge and comes
 * from the config (`routing`). Pure: the feed attaches the result, tests pin
 * it, D executes it.
 * ============================================================ */

import type { CanonicalItem, Digest } from "../contracts";
import { labelKey, personName } from "../text";
import { invoiceDecision } from "./score";

export type ProposalAction =
  /** a person is waiting for an answer: the panel offers a draft */
  | { kind: "reply" }
  /** a call only the owner makes: pricing, budget, ownership, a routing to judge */
  | { kind: "decide" }
  /** route a Linear ticket: owner (by name), state, priority */
  | { kind: "route"; assignee?: string; state?: "Todo" | "Backlog"; priority?: number }
  /** valid, not now */
  | { kind: "backlog" }
  | { kind: "cancel"; comment: string }
  /** nothing pending: done here, read/archived at the source */
  | { kind: "clear" };

export interface Proposal {
  bucket: "me" | "approve";
  action: ProposalAction;
  /** stable id of the rule, the unit agreement is counted in */
  rule: string;
  /** the proposal in one line ("Move GRO-42 to Backlog") */
  title: string;
  /** why, in the owner's terms */
  why: string;
}

export interface ProposalInput {
  source: string;
  kind: string;
  title: string;
  fromName?: string;
  invoiceAsk?: boolean;
  sourceMeta?: Record<string, unknown>;
  digest?: { ask?: string | null; u?: number; type?: string; action?: string } | null;
  /** the ticket or thread body, for "Suggested owner:" */
  full?: string;
  /** the company's label and project map */
  routing?: OwnerRouting;
}

/** The one way to turn a stored item into a ProposalInput. The feed and the
 * executor (D, Do all) both use it, so the plan on screen is the plan that
 * runs. The card alone is not enough: it carries no description, so a ticket
 * whose text names a "Suggested owner" would show one plan and run another. */
export function proposalInputFor(
  item: CanonicalItem,
  digest: Digest | null | undefined,
  routing?: OwnerRouting,
): ProposalInput {
  return {
    source: item.source,
    kind: item.kind,
    title: digest?.line ?? digest?.gist ?? item.title,
    fromName: personName(item.from.name),
    invoiceAsk: invoiceDecision(item) ? true : undefined,
    sourceMeta: item.sourceMeta,
    digest: digest ? { ask: digest.ask ?? null, u: digest.u, type: digest.type, action: digest.action } : null,
    full: item.body.full ?? "",
    routing,
  };
}

/* ---------- learning from what the owner did without the plan ----------
 * A common answer to a plan is neither yes nor no: the owner opens the ticket,
 * fixes it another way, and comes back. Asking for a reason then gets a guess.
 * Instead the app reads the ticket as it was left and compares it with the
 * plan: the same thing is a yes, the same kind of move with other details is an
 * edit (and `final` says what the owner chose), a different move is a no. */

/** A Linear issue as it stands now (names, as Linear shows them). */
export interface IssueNow {
  state?: string;
  stateType?: string;
  /** every name the assignee goes by: name, display name, email */
  assignee?: string[];
  priority?: number;
  project?: string;
}

export interface SelfOutcome {
  verdict: Verdict;
  reason: string;
  /** what the owner did instead, when it differs from the plan */
  final?: Record<string, unknown>;
  /** one line for the toast */
  summary: string;
}

const same = (a: string | undefined, b: string | undefined) => !!a && !!b && labelKey(a) === labelKey(b);

function assigneeMatches(want: string, names: string[] | undefined): boolean {
  const w = labelKey(want);
  return (names ?? []).some((n) => {
    const k = labelKey(n);
    const local = k.split("@")[0]!;
    return k === w || local === w.split("@")[0] || k.startsWith(w) || w.startsWith(k);
  });
}

/** What the owner's own handling says about a plan. `now` is the Linear issue
 * after the owner worked on it; absent for Slack and email, where an owner who
 * handled the card is proof that it needed them. */
export function learnFromSelf(plan: ProposalAction, now?: IssueNow): SelfOutcome {
  if (plan.kind === "clear" || !now) {
    return { verdict: "reject", reason: "Needs me", final: { handled: "owner" }, summary: "Closed. Next time I'll leave it to you" };
  }
  const closed = now.stateType === "completed" || now.stateType === "canceled";
  const finalState: Record<string, unknown> = {
    ...(now.state ? { state: now.state } : {}),
    ...(now.assignee?.[0] ? { assignee: now.assignee[0] } : {}),
    ...(now.priority !== undefined ? { priority: now.priority } : {}),
    ...(now.project ? { project: now.project } : {}),
  };
  if (plan.kind === "cancel") {
    return now.stateType === "canceled"
      ? { verdict: "accept", reason: "Done myself", summary: "Closed. You canceled it, as planned" }
      : { verdict: closed ? "edit" : "reject", reason: "Done myself", final: finalState, summary: "Closed. Learned what you did instead" };
  }
  if (closed) {
    return { verdict: "reject", reason: "Done myself", final: finalState, summary: `Closed. You moved it to ${now.state ?? "done"}` };
  }
  if (plan.kind === "backlog") {
    return now.stateType === "backlog"
      ? { verdict: "accept", reason: "Done myself", summary: "Closed. You moved it to Backlog, as planned" }
      : { verdict: "edit", reason: "Done myself", final: finalState, summary: "Closed. Learned what you changed" };
  }
  if (plan.kind === "route") {
    const okAssignee = !plan.assignee || assigneeMatches(plan.assignee, now.assignee);
    const okState = !plan.state || same(plan.state, now.state) || (plan.state === "Backlog" ? now.stateType === "backlog" : now.stateType === "unstarted");
    const okPriority = plan.priority === undefined || plan.priority === now.priority;
    return okAssignee && okState && okPriority
      ? { verdict: "accept", reason: "Done myself", summary: "Closed. You routed it as planned" }
      : { verdict: "edit", reason: "Done myself", final: finalState, summary: "Closed. Learned what you changed" };
  }
  // reply / decide plans are the owner's anyway
  return { verdict: "accept", reason: "Done myself", summary: "Closed" };
}

/** What a card the sync closed teaches, from the evidence the sweep left
 * ("owner replied", "owner updated in Linear", ...) or from the card itself:
 * `lastMine` says its newest message is the owner's. The second signal matters
 * because a card often closes as "read in Slack/Linear" right after the owner
 * replied there. A read mark alone, or someone else's move, teaches nothing.
 * - the owner's card (Needs you), answered or updated: the bucket was right;
 * - a Linear plan (route, backlog, cancel) the owner answered or updated: read
 *   the ticket (learnFromSelf). A comment like "@jordan take this" IS routing;
 * - any other plan whose card the owner answered: it needed the owner. */
export type ObservedLesson = "accept" | "read-ticket" | "needs-me" | null;

export function observedLesson(
  evidence: string,
  plan: Pick<Proposal, "bucket" | "action">,
  linearIssue: boolean,
  lastMine = false,
): ObservedLesson {
  // the assistant's own closes are not the owner's answer, whatever the card shows
  if (/^(auto:|assistant:|moved to )/.test(evidence)) return null;
  const answered = /^owner (replied|commented)/.test(evidence) || lastMine;
  const updated = /^owner updated in Linear/.test(evidence);
  if (!answered && !updated) return null;
  if (plan.bucket === "me") return "accept";
  const k = plan.action.kind;
  if (linearIssue && (k === "route" || k === "backlog" || k === "cancel")) return "read-ticket";
  return answered ? "needs-me" : null;
}

/** Whether the issue changed since the card last saw it (a person edited it
 * in Linear): then a plan must not overwrite it. */
export function issueDrifted(seen: Record<string, unknown>, now: IssueNow): boolean {
  const seenState = typeof seen.status === "string" ? seen.status : undefined;
  const seenAssignee = typeof seen.assignee === "string" ? seen.assignee : undefined;
  const seenPriority = typeof seen.priority === "number" ? seen.priority : undefined;
  if (seenState && now.state && !same(seenState, now.state)) return true;
  if ((seenAssignee ?? "") !== "" ? !assigneeMatches(seenAssignee!, now.assignee) : (now.assignee?.length ?? 0) > 0) return true;
  if (seenPriority !== undefined && now.priority !== undefined && seenPriority !== now.priority) return true;
  return false;
}

/** "Work like this goes to this person": the company's own map (config
 * `routing`). Labels first (they describe the work), then the project. The
 * executor resolves `owner` (an email, or a name as Linear shows it) to a
 * user id. */
export interface OwnerRule {
  /** case-insensitive regular expression; config validates it */
  match: string;
  owner: string;
  why?: string;
}
export interface OwnerRouting {
  labels: readonly OwnerRule[];
  projects: readonly OwnerRule[];
}

/** The rule that names an owner for this text, with its reason filled in. */
function ownerFor(rules: readonly OwnerRule[] | undefined, text: string): { owner: string; why: string } | null {
  const hit = rules?.find((r) => new RegExp(r.match, "i").test(text));
  return hit ? { owner: hit.owner, why: hit.why ?? `this goes to ${short(hit.owner)}` } : null;
}

const SUGGESTED_OWNER = /suggested owner\s*[:—-]\s*@?([A-Za-z][\w.@-]*(?:\s[A-Z][\w-]*)?)/i;

function meta<T>(m: Record<string, unknown> | undefined, k: string): T | undefined {
  return (m?.[k] as T | undefined) ?? undefined;
}

export function proposeFor(c: ProposalInput): Proposal {
  const m = c.sourceMeta ?? {};
  const d = c.digest ?? null;
  const key = meta<string>(m, "key") ?? "";
  const label = key || c.title;

  if (c.invoiceAsk) {
    return { bucket: "me", action: { kind: "decide" }, rule: "invoice-approval", title: `Approve or reject the invoice from ${c.fromName ?? "the sender"}`, why: "An invoice waits on your approval. It is never cleared automatically." };
  }

  if (c.source === "linear" && c.kind === "issue_triage") {
    const parent = meta<string>(m, "parent");
    if (parent) {
      return { bucket: "approve", action: { kind: "backlog" }, rule: "triage-subtask", title: `Move ${label} to Backlog`, why: `It is a subtask of ${parent}. The parent gets routed; its children follow it.` };
    }
    if (!meta<number>(m, "priority")) {
      return { bucket: "approve", action: { kind: "backlog" }, rule: "triage-no-priority", title: `Move ${label} to Backlog`, why: "No priority yet: nobody has said how much it matters, so it is still being shaped." };
    }
    const suggested = SUGGESTED_OWNER.exec(c.full ?? "")?.[1]?.trim();
    if (suggested) {
      return { bucket: "approve", action: { kind: "route", assignee: suggested, state: "Todo" }, rule: "triage-suggested-owner", title: `Route ${label} to ${suggested}`, why: `The ticket names "Suggested owner: ${suggested}".` };
    }
    const labels = meta<string[]>(m, "labels") ?? [];
    for (const l of labels) {
      const hit = ownerFor(c.routing?.labels, l);
      if (hit) return { bucket: "approve", action: { kind: "route", assignee: hit.owner, state: "Todo" }, rule: "triage-owner-map", title: `Route ${label} to ${short(hit.owner)}`, why: `Label "${l}": ${hit.why}.` };
    }
    const project = meta<string>(m, "project") ?? "";
    const phit = project ? ownerFor(c.routing?.projects, project) : null;
    if (phit) {
      return { bucket: "approve", action: { kind: "route", assignee: phit.owner, state: "Todo" }, rule: "triage-owner-map", title: `Route ${label} to ${short(phit.owner)}`, why: `Project "${project}": ${phit.why}.` };
    }
    return { bucket: "me", action: { kind: "decide" }, rule: "triage-needs-routing", title: `Route ${label}`, why: "No rule names its owner. Add one to `routing` in the company config, or route it yourself." };
  }

  // a ticket that is already finished asks nothing of anyone
  const statusType = meta<string>(m, "statusType") ?? "";
  if (c.source === "linear" && (statusType === "completed" || statusType === "canceled")) {
    return { bucket: "approve", action: { kind: "clear" }, rule: "linear-closed", title: c.title, why: `The ticket is already ${statusType === "canceled" ? "canceled" : "done"}. Nothing is left to do on it.` };
  }

  if (c.source === "linear" && c.kind === "issue_mine") {
    return { bucket: "me", action: { kind: "decide" }, rule: "assigned-to-you", title: key && !c.title.includes(key) ? `${key}: ${c.title}` : c.title, why: "Your own ticket, assigned to you." };
  }

  const direct = c.source === "slack" && (c.kind === "dm" || c.kind === "mention" || c.kind === "thread");
  if (d?.ask) {
    const type = d.type ?? "";
    const reply = type === "reply" || ((c.source === "slack" || c.source === "gmail") && type !== "decision");
    return {
      bucket: "me",
      action: { kind: reply ? "reply" : "decide" },
      rule: reply ? "asked-reply" : "asked-decide",
      title: d.ask,
      why: reply ? "Someone asked you directly." : "A decision that is yours to make.",
    };
  }
  if (!d && direct) {
    return { bucket: "me", action: { kind: "reply" }, rule: "direct-unread", title: `${c.fromName ?? "Someone"} wrote to you`, why: "A direct message the brief has not read yet: shown to you until it has." };
  }
  if (d && (d.u ?? 0) >= 2) {
    return { bucket: "me", action: { kind: "decide" }, rule: "urgent-no-ask", title: c.title, why: "The brief rates it urgent, though nothing is asked outright." };
  }
  if (d && (d.u ?? 0) === 0) {
    return { bucket: "approve", action: { kind: "clear" }, rule: `nothing-pending:${c.source}`, title: c.title, why: "The brief read it and found nothing pending." };
  }
  if (d) {
    return { bucket: "approve", action: { kind: "clear" }, rule: `worth-a-look:${c.source}`, title: c.title, why: "Nothing asked, mildly relevant. Clear it, or say why it matters." };
  }
  return { bucket: "me", action: { kind: "decide" }, rule: "unread", title: c.title, why: "Not read by the brief yet." };
}

function short(owner: string): string {
  const s = owner.includes("@") ? owner.split("@")[0] : owner.split(/\s+/)[0];
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/* ---------- agreement ---------- */

export type Verdict = "accept" | "edit" | "reject";

/** "Not now" under X parks the card until tomorrow, exactly like W. It says
 * nothing about whether the plan was right, so it is never a vote on the
 * rule. */
export const POSTPONE_REASON = "Not now";

/** How often the owner took this rule's proposal as it stood, over the last
 * N reviews of it. */
export function agreement(
  verdicts: readonly Verdict[],
  window = 100,
): { n: number; accepted: number; rate: number | null } {
  const last = verdicts.slice(-window);
  const accepted = last.filter((v) => v === "accept").length;
  return { n: last.length, accepted, rate: last.length ? accepted / last.length : null };
}


/** What each rule means, in the owner's words, for the Assistant page. */
const RULE_LABELS: Record<string, string> = {
  "triage-subtask": "Triage subtask → Backlog",
  "triage-no-priority": "Triage ticket with no priority → Backlog",
  "triage-suggested-owner": "Triage ticket → its \"Suggested owner\"",
  "triage-owner-map": "Triage ticket → owner by label or project",
  "triage-needs-routing": "Triage ticket with no known owner → you route it",
  "assigned-to-you": "Your own open ticket → you",
  "linear-closed": "Finished or canceled ticket → clear",
  "asked-reply": "Someone asked you → your answer",
  "asked-decide": "A decision → yours",
  "direct-unread": "A DM not briefed yet → you",
  "urgent-no-ask": "Urgent, nothing asked → you",
  "invoice-approval": "Invoice to approve → you",
  "nothing-pending": "Nothing pending → clear",
  "worth-a-look": "Nothing asked, mildly relevant → clear",
  unread: "Not briefed yet → you",
};

export function ruleLabel(rule: string): string {
  const [base, source] = rule.split(":");
  const src = source ? ` (${source === "gmail" ? "email" : source.charAt(0).toUpperCase() + source.slice(1)})` : "";
  return (RULE_LABELS[base] ?? rule) + src;
}

/** A rule the assistant still proposes. Reviews of a removed rule stay in the
 * log but no longer show as a rule. */
export function isLiveRule(rule: string): boolean {
  return rule.split(":")[0] in RULE_LABELS;
}
