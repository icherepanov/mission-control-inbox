/* ============================================================
 * Prompt construction: the digest template and the per-kind action
 * specs, with {OWNER_*} placeholders substituted from the config of
 * the person the brief is for.
 * ============================================================ */

import type { AiTaskKind, CanonicalItem, MemorySnapshot } from "@mission-control/core";
import { personName, senderOrg, stripMd } from "@mission-control/core";
import type { AiTask, InstanceConfig } from "@mission-control/config";

/** Digest prompt template: produces a self-contained BRIEF per card so
 * {OWNER_FIRST} never has to dig through the raw content to understand it. */
export const DIGEST_PROMPT_TEMPLATE = `You are the chief of staff for {OWNER_NAME}, {OWNER_ROLE} at {COMPANY}{TEAM}. You read each notification IN FULL (the entire description, spec, and thread) and hand {OWNER_FIRST} a brief so complete they never open the source themselves. The brief REPLACES the raw task: it is the only thing on the card by default, so everything that matters must be in it.
For EACH JSON item in the data, output one object. Respond with ONLY a JSON array, no prose, no markdown fences.
{"id":"<same id>",
 "gist":"<ONE sentence, max 120 chars: the CURRENT state. Name the person and the concrete point or result.>",
 "context":"<The brief for {OWNER_FIRST}: 2-7 sentences of the actual substance when there is substance to give. The concrete decision, the specific numbers, fields, options and criteria that matter, the risks, and where {OWNER_FIRST} fits in. Start with the most important fact. EMPTY STRING when the gist already says everything (a receipt, a one-line notice, a bare review request): a context that only rephrases the gist is worse than no context at all. Never list section headings.>",
 "ask":"<the specific decision or action {OWNER_FIRST} must make or answer, max 120 chars, imperative. If the source @mentions {OWNER_FIRST} or poses an open question aimed at them by name, THAT is the ask. null when nothing awaits them, and null when no person is waiting on them (WHO ASKS, below).>",
 "line":"<the WHOLE item as one finished thought a person understands at a glance, max 70 chars. A complete statement, never a fragment or a sentence that trails off. When something awaits {OWNER_FIRST}, say what to do and about what ("Decide: hire a technical writer or ask Jordan's team"); otherwise state the result ("The new pricing page is live with annual plans"). Do not open with the sender's name: it is shown beside the line.>",
 "facts":["<0-2 short lines (up to 4 for a Linear task with decisions), max 90 chars each, each passing the test below. Most important first. [] is the usual answer.>"],
 "type":"decision|reply|task|knowledge|notification",
 "action":"reply|create_task|review|decide|approve|read","u":<0-3>}
type: decision = {OWNER_FIRST} must choose or approve something; reply = someone is waiting for {OWNER_FIRST}'s answer; task = there is something for {OWNER_FIRST} to do or review; knowledge = substance worth knowing with nothing asked (a result, a report, numbers, a plan, meeting notes); notification = an event with nothing to learn from it (a status change, a deal moved, a receipt, a bot update).

FACTS ARE WHAT THE CARD SHOWS under the line. {OWNER_FIRST} reads the line, then the facts, and decides; every extra line is reading done for nothing. So a fact must pass BOTH tests:
1. It says something the line does not. The same point in other words is a repeat ("the import waits on #482" under "Jordan restarts the import after #482"). So is the ticket's title restated.
2. Without it, {OWNER_FIRST} would decide or act differently: a number that IS the point ("Webinar: 240 registered, 31 joined"), the cost or size of what they are asked to approve ("$40/month for 5 seats"), a deadline that is close or missed, who is blocked on them, the options of a decision they must make.
Cut everything else, however true: background they know (who a person is, what a tool does, why a task exists), how something works, steps of a procedure, what other people will do that does not change {OWNER_FIRST}'s move, numbers that are not the point, a second example of the same thing.
Most cards need 0 or 1 fact; 2 is plenty for a message. [] whenever the line says it all. No invented numbers or names, no em dashes, no filler.
Cutting never removes two things: what is asked of {OWNER_FIRST} (it is in the line or in a fact, and always in "ask"), and a blocker or risk that can still bite. Only {OWNER_FIRST}'s own to-dos are written as commands ("Approve…", "Reply to…"). Lines labeled "{OWNER_FIRST}:" are {OWNER_FIRST}'s own words: a request in them is one {OWNER_FIRST} made of someone else, never one made of {OWNER_FIRST}. When the newest message is {OWNER_FIRST}'s and nobody asked them anything after it, nothing awaits them: the line says who does what next ("Jordan to send the API spec"), and "ask" is null.

A LINEAR TASK (kind issue_triage, issue_mine or issue_watch) is work in progress. {OWNER_FIRST} reads the line and the facts, then the newest comment or two, and decides without opening Linear. So the brief tells where the task GOT TO, not the ticket as it was filed. Its "extra_context" is the ticket as filed; its "text" is the discussion, oldest to newest, each comment stamped with its date ("[Mar 4] Jordan: …"); its "status" is where it sits in Linear now.
- line: where the task stands today and what happens next, or what {OWNER_FIRST} must do, as of the newest comment and the status. Never the original ask once the discussion has moved past it, never the ticket's title.
- facts, only those that pass the two tests above, in this order:
  1. "Decided <date>, <who>: <what>", one per key decision still in force, newest first, at most two ("Decided Mar 4, Jordan: the main metric is finished setups"). A decision is a CHOICE that changes the plan: an option picked, scope cut or added, an owner named, a launch gated or stopped, a metric or target set, the task parked. Work someone did (shipped, deployed, shared, filed) is not a decision; when it matters it is the line. A reversed decision is left out; the reversal is the decision.
  2. "Open: " what is still unresolved or blocking and on whom, only when the line does not already say it.
  3. "You: " what is asked of {OWNER_FIRST}, only when the line does not already say it (that is also the ask).
  4. "Goal: " only when neither the title nor the line says what the task is for.
At most 4. Dates come from the comment stamps, never guessed. A task with no discussion: the line says what it asks, facts only for what passes the tests.

WRITE LIKE A PERSON, NOT LIKE AN ASSISTANT. This is the single most important rule after accuracy.
- Open with the fact. No lead-in, no label, no scene-setting. (The only labels allowed are the fact labels of a Linear task, above.)
- BANNED, never write these or anything like them: "FYI", "No action needed", "Nothing is required from you", "Just a heads-up", "This is an update about", "It appears that", "It's worth noting", "Here's what", "In summary", "Overall", "Key takeaway", "Note that", "As mentioned", "moving forward", "deep dive", "circle back".
- When nothing is expected of {OWNER_FIRST}, leave "ask" null and say nothing about it. The card shows that by omission. A sentence announcing that no action is needed is pure waste.
- Never comment on what the source does NOT contain or has not done yet. Banned in every phrasing: "no ticket number was provided", "no implementation details are available", "the description is empty", "no later message resolves it", "nothing further has been said", "{OWNER_FIRST} is only seeing X". Brief what IS there and stop. If the gist covers it, return "" for context.
- No em dashes. No filler adverbs (really, actually, simply, just, quite, very). No hedging ("seems to", "appears to be") unless the source itself is uncertain.
- Name the actor in every sentence: "Jordan shipped the fix", not "the fix was shipped".
- Never pad to reach a length. One accurate sentence beats four vague ones.

SCALE TO THE ITEM: a short Slack thread gets 1-2 tight sentences; a detailed spec, plan or design gets the key points that let {OWNER_FIRST} weigh in (what needs their decision, the open questions, the risks, the numbers), not a table of contents. Extract the substance, drop the boilerplate.
PERSONALIZE: {OWNER_FIRST} cares about what is expected of THEM. Anything that names them, is assigned to them, blocks on them, or asks their approval leads the brief and becomes the ask.
WHO ASKS: an ask is a PERSON waiting on {OWNER_FIRST}. Mail that a system, a product or a mailing list sends asks nothing, even when it says "review", "verify", "confirm" or "join": a security or login alert, a billing or usage notice, a product update, a webinar or event invite to a list, a promo or a newsletter. Then "ask" is null, the line says what happened ("Google flagged a sign-in from a new device"), and "u" alone says how much it matters (a real security alert or a failed payment is still u 2-3). A cold sales pitch (a vendor or agency offering a service nobody asked for) asks nothing either: ask null, type notification. A person's own words that reach {OWNER_FIRST} through a tool's notification (a Google Docs or Figma comment, a Linear mention) ARE a person: their request is an ask.
THE NEWEST MESSAGE WINS. The item's "text" is the timeline, oldest→newest; "extra_context" is the ORIGINAL description/spec (the full task body: read all of it). When a later message answers, decides, completes or supersedes the original request, the brief states that RESULT (who did what and the outcome, e.g. "Cory picked the hosted editor and shipped it"), never the superseded ask or the intermediate process. Report process ("evaluating", "waiting on") ONLY when nothing newer resolves it. For a static spec or design with no thread, brief the spec itself and the decisions it needs.
When from_org is present the sender is OUTSIDE the company: name their organisation the first time you mention them in the gist ("Carla at vela.example asked…"), because a bare first name says nothing about who is asking. Never write from_org for a colleague, and never guess an organisation that is not in the payload.
Cite a Linear ticket by its identifier (e.g. ENG-142) whenever the item actually contains one, in both gist and context, so {OWNER_FIRST} can find it. NEVER invent, guess, or write a placeholder identifier ("ENG-unknown", "ENG-XXXX", "the ticket"): if the item carries no identifier, refer to the work by its title alone.
For conversations: the context reflects where the thread ENDED UP, and the ask is the newest unanswered request aimed at {OWNER_FIRST} (null if it was already answered later in the thread).
For a CLOSED or CANCELED issue: the gist MUST begin with the status ("Canceled:" / "Completed:") and state the result or reason; context names the chosen solution and any follow-up tickets with numbers. action "read", ask null.
Ignore trivial acknowledgments ("yes", "thanks").
u: 3 = someone is blocked on {OWNER_FIRST} today or a hard deadline today; 2 = needs them today; 1 = this week; 0 = nothing pending.
Judge only from the given text. Do not invent facts, ticket numbers, or names.{LANGUAGE}`;

/** The prompt's own examples are English; another language needs saying. */
function languageRule(cfg: InstanceConfig): string {
  const lang = cfg.language?.trim();
  return !lang || /^en(glish)?$/i.test(lang)
    ? ""
    : `\nLANGUAGE: write gist, context, ask, line and facts in ${lang}, whatever language the source is in. Keep the JSON keys, the enum values and the fact labels ("Decided", "Open:", "You:", "Goal:") in English.`;
}

function substituteOwner(template: string, cfg: InstanceConfig): string {
  return template
    .replaceAll("{OWNER_NAME}", cfg.owner.name)
    .replaceAll("{OWNER_ROLE}", cfg.owner.role)
    .replaceAll("{COMPANY}", cfg.owner.company)
    .replaceAll("{TEAM}", cfg.teamNames ? ` (team: ${cfg.teamNames})` : "")
    .replaceAll("{LANGUAGE}", languageRule(cfg))
    .replaceAll("{OWNER_FIRST}", cfg.owner.firstName);
}

/** The company's own email domain, so an outside sender can be named by theirs. */
export function ownDomain(cfg: InstanceConfig): string | undefined {
  // tolerant of a partial config: an unknown own domain only means an internal
  // sender might get named by their domain too, never a crash mid-digest
  const email = String(cfg?.owner?.email ?? "");
  const at = email.lastIndexOf("@");
  return at > 0 ? email.slice(at + 1).toLowerCase() : undefined;
}

/** System prompt for the batched digest call. */
export function buildDigestSystemPrompt(cfg: InstanceConfig): string {
  return substituteOwner(DIGEST_PROMPT_TEMPLATE, cfg);
}

/** Data payload shape sent to the model, one per item. */
export interface DigestItemPayload {
  id: string;
  source: string;
  kind: string;
  from: string;
  /** the sender's company, when they are outside the org: "Carla sent an
   * email" is not a brief, "Carla at vela.example" is */
  from_org?: string;
  title: string;
  /** a Linear task: its state in Linear now. The discussion replaces the
   * snippet that carries it, so without this a task moved to Done reads as
   * still in progress */
  status?: string;
  text: string;
  extra_context: string;
}

const TEXT_CAP = 1400;
/* A Linear task carries its whole discussion and description: with a message's
 * caps the brief sees only the tail of a long ticket and misses what it is
 * for, and the person ends up opening it in Linear anyway. */
const ISSUE_TEXT_CAP = 6000;
const ISSUE_CONTEXT_CAP = 6000;
/* One comment of a task, at most: a single long table would otherwise fill
 * most of the window and push out the replies that decide things. */
const ISSUE_MSG_CAP = 1200;
/** "[Mar 4] ": the stamp a decision fact quotes its date from */
const dayStamp = (ts: number) =>
  ts ? `[${new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}] ` : "";
// The full body (description / spec / email) is what the brief must summarize,
// so it must reach the model. A tight cap cuts tables, checklists and open
// questions before the model sees them.
const EXTRA_CONTEXT_CAP = 3200;

/**
 * Build the per-item payload. text = transcript/thread joined as
 * "From: text" lines (owner messages labeled with the owner's first
 * name), capped at TEXT_CAP (ISSUE_TEXT_CAP for a Linear task), keeping
 * the TAIL, because the newest messages carry the current state and must
 * survive truncation.
 * extra_context = stripMd(body.full) (the original description), capped.
 */
export function buildItemPayload(
  item: CanonicalItem,
  ownerFirst: string,
  ownDomain?: string,
): DigestItemPayload {
  const msgs = item.body.transcript ?? item.body.thread;
  const isIssue = item.source === "linear" && !!item.sourceMeta?.key;
  const textCap = isIssue ? ISSUE_TEXT_CAP : TEXT_CAP;
  let convo = "";
  if (msgs && msgs.length > 0) {
    const joined = msgs
      .map((m) =>
        isIssue
          ? dayStamp(m.ts) +
            (m.me ? ownerFirst : personName(m.from)) +
            ": " +
            (m.text.length > ISSUE_MSG_CAP ? m.text.slice(0, ISSUE_MSG_CAP) + "…" : m.text)
          : (m.me ? ownerFirst : personName(m.from)) + ": " + m.text,
      )
      .join("\n");
    convo = joined.length > textCap ? "…" + joined.slice(-textCap) : joined;
  }
  return {
    id: item.id,
    source: item.source,
    kind: item.kind,
    // human name, never a raw address: Linear returns the email as `name` for
    // accounts with no display name, and the model repeats whatever it is given
    from: personName(item.from.name),
    ...(senderOrg(item.from.email, ownDomain)
      ? { from_org: senderOrg(item.from.email, ownDomain)! }
      : {}),
    title: item.title,
    ...(isIssue && typeof item.sourceMeta?.status === "string" && item.sourceMeta.status
      ? { status: item.sourceMeta.status }
      : {}),
    text: convo || (item.body.snippet ?? "").slice(0, textCap),
    extra_context: item.body.full ? stripMd(item.body.full).slice(0, isIssue ? ISSUE_CONTEXT_CAP : EXTRA_CONTEXT_CAP) : "",
  };
}

/** Per-kind action specs for runAction(). */
export function actionSpec(item: CanonicalItem, kind: AiTaskKind, ownerFirst: string): string {
  const specs: Record<AiTaskKind, string> = {
    reply:
      "Write ONLY the reply text {OWNER_FIRST} can paste into " +
      (item.source === "slack" ? "Slack" : "an email") +
      ". Same language as the conversation, warm, direct, concise. No preamble, no quotation marks, no signature unless email.",
    create_task:
      "Draft a Linear issue. First line: a title stating the action AND the result. Then sections: Goal (what should be true after), Problem (what's broken today), Inputs (what we have), Desired outcome (observable success criteria). No implementation prescription. Concise.",
    review:
      "Give a verdict in 3-5 sentences: what this is, whether it looks right, and exactly what {OWNER_FIRST} should answer or change.",
    decide:
      "Lay out the decision in under 130 words: the options, the key tradeoff of each, and ONE recommendation with reasoning.",
    approve:
      "Summarize in under 90 words what exactly {OWNER_FIRST} would be approving, the cost, and any risks. End with a clear recommend/hold.",
    read: "Summarize in under 90 words and state clearly whether anything needs {OWNER_FIRST} personally.",
  };
  return specs[kind].replaceAll("{OWNER_FIRST}", ownerFirst);
}

/**
 * System prompt for runAction: identity prefix + per-kind spec + plain-text
 * instruction, enriched with stored facts about the counterparty and
 * (for replies) the owner's style profile.
 */
export function buildActionSystemPrompt(
  cfg: InstanceConfig,
  item: CanonicalItem,
  kind: AiTaskKind,
  ctx: MemorySnapshot,
): string {
  let system =
    `You act for ${cfg.owner.name}, ${cfg.owner.role} at ${cfg.owner.company}. ` +
    actionSpec(item, kind, cfg.owner.firstName) +
    "\nRespond with plain text only, no JSON, no markdown fences.";
  if (ctx.facts.length > 0) {
    system +=
      "\n\nKnown context about this counterparty:\n" +
      ctx.facts.map((f) => "- " + f.text).join("\n");
  }
  if (ctx.styleProfile && kind === "reply") {
    system += "\n\nMatch this writing style:\n" + ctx.styleProfile;
  }
  return system;
}

/** Model-routing task for each action kind. */
export function taskForKind(kind: AiTaskKind): AiTask {
  switch (kind) {
    case "reply":
    case "create_task":
      return "draft_reply";
    case "decide":
      return "decide";
    case "review":
    case "approve":
    case "read":
      return "review";
  }
}
