/* ============================================================
 * One-tap routing suggestions for triage cards. The model reads the
 * task, the team directory, and each teammate's ACTUAL current work
 * (recent assigned issues from Linear), then proposes who should own
 * it, at what stage (Todo now / Backlog later), priority, and a
 * deadline. The suggestion is a PROPOSAL: nothing routes until the
 * owner taps it, and the API layer validates every field against the
 * live team options before writing.
 * ============================================================ */

import type { CanonicalItem, TeamMember } from "@mission-control/core";
import { memberLabel } from "@mission-control/core";
import type { InstanceConfig } from "@mission-control/config";
import type { LLMGateway } from "./gateway";
import { parseJsonObject } from "./parse";
import {
  buildItemPayload,
  ownDomain,
} from "./prompts";

/** structurally matches the linear adapter's MemberWorkload: enrichment
 * must not depend on adapter packages */
export interface RoutingWorkload {
  email: string;
  name: string;
  active: number;
  recent: { title: string; project?: string }[];
}

export interface RoutingProject {
  name: string;
  description?: string;
}

export interface RouteSuggestion {
  /** roster member's label, validated against the directory */
  assignee: string;
  assigneeEmail: string;
  /** where the ticket goes when assigned: current sprint or later */
  status: "Todo" | "Backlog";
  priority: "Urgent" | "High" | "Medium" | "Low" | "None";
  /** ISO date, never null. Every routed task gets a deadline; the default is
   * the end of the current week, and anything later must be justified in
   * `why`. */
  dueDate: string;
  /** the model judged this task bigger than one week of work: the card shows
   * a "worth splitting" hint, because the routing assumes week-sized tasks */
  oversized: boolean;
  /** project to file under, validated against the live list; null = none */
  project: string | null;
  /** team to move to, validated against the live list; null = stay put */
  team: string | null;
  /** one line of reasoning shown next to the one-tap button */
  why: string;
}

/**
 * The default deadline: Friday of the CURRENT week. Routed on a Friday or on
 * the weekend, "this week" has nearly run out, so it means the coming Friday:
 * a due date that is already tonight is a deadline nobody can act on.
 */
export function endOfWeek(now: number): string {
  const d = new Date(now);
  const day = d.getUTCDay(); // 0 Sun … 5 Fri, 6 Sat
  let add = 5 - day;
  if (add <= 0) add += 7; // Fri/Sat/Sun -> next Friday
  d.setUTCDate(d.getUTCDate() + add);
  return d.toISOString().slice(0, 10);
}

const PRIORITIES = ["Urgent", "High", "Medium", "Low", "None"] as const;

export interface RoutingContext {
  projects: RoutingProject[];
  /** team names; the first one is the card's current team */
  teams: string[];
  currentTeam?: string;
}

export function buildRoutingSystemPrompt(
  cfg: InstanceConfig,
  directory: TeamMember[],
  workload: RoutingWorkload[],
  today: string,
  ctx: RoutingContext = { projects: [], teams: [] },
): string {
  const dir = directory.map((m) => `- ${memberLabel(m)} <${m.email}>`).join("\n");
  const projects = ctx.projects
    .map((p) => `- ${p.name}${p.description ? ` — ${p.description}` : ""}`)
    .join("\n");
  const work = workload
    .map(
      (w) =>
        `- ${w.name} <${w.email}> (${w.active} open): ` +
        w.recent.map((r) => r.title + (r.project ? ` [${r.project}]` : "")).join(" · "),
    )
    .join("\n");
  return `You are the chief of staff for ${cfg.owner.name}, ${cfg.owner.role} at ${cfg.owner.company}. A new task sits in the triage queue; propose how ${cfg.owner.firstName} should route it.

TEAM DIRECTORY (the only people a task can be routed to):
${dir}

WHAT EACH PERSON IS WORKING ON RIGHT NOW (their open Linear issues, newest first):
${work || "(no workload data — route by the task's subject matter)"}

ACTIVE PROJECTS (a task can be filed under one — match by MEANING, the descriptions say what each project is for):
${projects || "(none)"}

TEAMS: ${ctx.teams.join(", ") || "(current team only)"}${ctx.currentTeam ? ` — the task currently sits in "${ctx.currentTeam}"` : ""}

Respond with ONLY a JSON object, no prose, no markdown fences:
{"assignee":"<name exactly as in the directory>","status":"Todo|Backlog","priority":"Urgent|High|Medium|Low","dueDate":"YYYY-MM-DD","oversized":true|false,"project":"<exact project name or null>","team":"<exact team name, or null to keep the current team>","why":"<=140 chars: the match, grounded in their current work>"}

Rules:
- Route to the person whose CURRENT WORK is closest to this task: match the subject (code, design, content, analytics, operations…) against the workload lists above, not job-title guesses.
- priority means exactly this, nothing else:
  · Urgent — the product is broken RIGHT NOW (checkout down, sign-in failing, a page returning 500). Reserve it for that.
  · High — must be done this week, no matter what.
  · Medium — done this week if there is free time.
  · Low — fine if it never gets done.
- status follows priority: Urgent and High are "Todo"; Medium is "Todo"; Low is "Backlog".
- dueDate: EVERY task gets one — today = ${today}, and the end of the current week is ${endOfWeek(Date.parse(today + "T12:00:00Z"))}. Default to the end of the current week. When the task itself names an earlier date or event, use that. A LATER date is allowed only when the work plainly cannot fit in a week — and then "why" must say so in plain words; an unjustified long deadline will be discarded.
- oversized: true when this task is realistically more than one week of work for one person — the team norm is week-sized tasks, and an oversized one should be split before it is scheduled. Otherwise false.
- project: only when the task clearly belongs to one of the ACTIVE PROJECTS by meaning; null otherwise. Never force a fit.
- team: null unless the task plainly belongs to a different team (e.g. a pure engineering task sitting in a marketing queue).
- why: name the evidence ("owns the checkout tickets", "already writes the onboarding emails"). Never restate the task. When the deadline is past this week, why must also carry the justification.
- If genuinely NO ONE on the list fits, use assignee "" — a wrong route costs more than no suggestion.
Judge only from the given material. Do not invent people, projects, or dates.`;
}

/**
 * Ask the model for a routing proposal and validate it hard: an assignee
 * that isn't in the directory, a stage outside Todo/Backlog, or a
 * nonsense date all degrade to null, and the card shows no chip.
 */
export async function suggestRouting(
  cfg: InstanceConfig,
  gateway: LLMGateway,
  item: CanonicalItem,
  directory: TeamMember[],
  workload: RoutingWorkload[],
  ctx: RoutingContext = { projects: [], teams: [] },
  now = Date.now(),
): Promise<RouteSuggestion | null> {
  if (!directory.length) return null;
  const today = new Date(now).toISOString().slice(0, 10);
  const raw = await gateway.complete({
    system: buildRoutingSystemPrompt(cfg, directory, workload, today, ctx),
    prompt: JSON.stringify({ task: buildItemPayload(item, cfg.owner.firstName, ownDomain(cfg)) }),
    task: "decide",
  });
  const obj = parseJsonObject(raw);
  if (!obj) return null;

  const name = typeof obj.assignee === "string" ? obj.assignee.trim() : "";
  const member = directory.find(
    (m) => memberLabel(m).toLowerCase() === name.toLowerCase() && name,
  );
  if (!member) return null;

  /* What each priority means, as the prompt says it. Urgent: the product is broken
   * right now · High: this week no matter what · Medium: this week if there is
   * free time · Low: fine if never done. "None" has no place in that scale, so
   * a model that says None means Low. */
  const priority: RouteSuggestion["priority"] =
    obj.priority === "None"
      ? "Low"
      : PRIORITIES.includes(obj.priority as (typeof PRIORITIES)[number])
        ? (obj.priority as RouteSuggestion["priority"])
        : "Medium";
  // status FOLLOWS priority, deterministically: only "fine if never done" work
  // belongs in the backlog; everything on this week's plate is Todo
  const status: RouteSuggestion["status"] = priority === "Low" ? "Backlog" : "Todo";

  const oversized = obj.oversized === true;

  /* Every task gets a deadline; the default is the end of the current week.
   * The model may name an EARLIER date the task itself implies. A LATER one is
   * accepted only with the model's own oversized claim as justification;
   * otherwise it clamps back to the week, because an unjustified long deadline
   * is how "this week" quietly becomes "someday". 90 days stays the ceiling
   * against a hallucinated far future. */
  const weekEnd = endOfWeek(now);
  let dueDate = weekEnd;
  if (typeof obj.dueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(obj.dueDate)) {
    const due = Date.parse(obj.dueDate + "T23:59:59");
    const inWindow = due > now && due < now + 90 * 86400_000;
    if (inWindow && (obj.dueDate <= weekEnd || oversized)) dueDate = obj.dueDate;
  }

  const projectName = typeof obj.project === "string" ? obj.project.trim() : "";
  const project =
    ctx.projects.find((p) => p.name.toLowerCase() === projectName.toLowerCase() && projectName)
      ?.name ?? null;
  const teamName = typeof obj.team === "string" ? obj.team.trim() : "";
  const team =
    ctx.teams.find(
      (t) =>
        t.toLowerCase() === teamName.toLowerCase() &&
        teamName &&
        t.toLowerCase() !== (ctx.currentTeam ?? "").toLowerCase(),
    ) ?? null;

  const why = typeof obj.why === "string" ? obj.why.trim().slice(0, 160) : "";
  return {
    assignee: memberLabel(member),
    assigneeEmail: member.email,
    status,
    priority,
    dueDate,
    oversized,
    project,
    team,
    why,
  };
}
