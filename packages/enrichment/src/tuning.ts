/* ============================================================
 * The tuning interview: a person says, in their own words, who they
 * work with and what they are driving, and this turns it into the
 * few fields that actually change their feed.
 *
 * Everything here is a PROPOSAL. The person sees each field as an
 * editable chip and saves it themselves. The model never writes to
 * a profile, and it cannot invent a category that would hide mail,
 * because the only fields it may return are the ones a person is
 * allowed to set about their own feed (see applyUserPrefs).
 * ============================================================ */

import { isDeferrable } from "@mission-control/core";
import type { InstanceConfig } from "@mission-control/config";
import type { LLMGateway } from "./gateway";
import { parseJsonObject } from "./parse";
import { ownDomain } from "./prompts";

/** What one answer can contribute. Every list is additive and short. */
export interface TuningProposal {
  /** people they must not keep waiting: names or email addresses */
  people: string[];
  /** projects and topics they are driving */
  focus: string[];
  /** Slack channels they work in, without the "#" */
  channels: string[];
  /** topics they said can wait */
  defer: string[];
  /** their own description of the job, when they gave one */
  role: string | null;
  /** the hour their day starts (0-23), when they named one */
  startHour: number | null;
  /** one line, in their own words, of what was understood */
  summary: string;
}

const EMPTY: TuningProposal = {
  people: [],
  focus: [],
  channels: [],
  defer: [],
  role: null,
  startHour: null,
  summary: "",
};

/** The lists are answers to a question, not inventories. */
const MAX_PER_LIST = 12;
/** Below three characters an entry matches half the inbox (`anyIn` is a
 * substring test), so the interview refuses it the same way the policy does. */
const MIN_ENTRY = 3;
const MAX_SUMMARY = 160;
/** A model phrase long enough to be a sentence is not a chip, and the write
 * boundary refuses one over 120. Truncating keeps the answer usable instead of
 * failing the whole save. */
const MAX_ENTRY = 120;
const MAX_ROLE = 120;

export function buildTuningSystemPrompt(cfg: InstanceConfig, teamNames: string): string {
  return [
    `You turn one spoken answer into triage settings for ${cfg.owner.company}.`,
    `The person speaking works at ${ownDomain(cfg)}. Their colleagues: ${teamNames || "unknown"}.`,
    "",
    "Return ONLY a JSON object, no prose, no markdown fences:",
    '{"people":[],"focus":[],"channels":[],"defer":[],"role":null,"startHour":null,"summary":""}',
    "",
    "Rules:",
    "- people: humans they must not keep waiting. Full names or email addresses exactly as spoken. Never a company, a project, or a tool.",
    "- focus: projects, launches, accounts or topics they are driving now. Short noun phrases, the words they used.",
    "- channels: Slack channels only, without the leading #. Only when they clearly mean a channel.",
    "- defer: topics they said can wait or do not care about. Never a person, and never anything about security, invoices, legal, or outages.",
    "- role: how they describe their own job, if they did. Otherwise null.",
    "- startHour: the hour their working day starts, 0-23, if they said one. Otherwise null.",
    "- summary: one sentence, second person, plain words: \"Got it: you never miss Dana, and the spring release comes first.\"",
    "",
    "Leave a list empty rather than guessing. Do not translate: keep their language.",
    "Never invent a name that was not spoken.",
  ].join("\n");
}

function cleanList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (typeof raw !== "string") continue;
    const entry = raw.trim().replace(/^#/, "").trim().slice(0, MAX_ENTRY);
    const key = entry.toLowerCase();
    if (entry.length < MIN_ENTRY || seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
    if (out.length >= MAX_PER_LIST) break;
  }
  return out;
}

function cleanHour(value: unknown): number | null {
  // `null` is the answer the prompt asks for when nobody named an hour, and
  // Number(null) is 0: reading it as "my day starts at midnight" would park
  // every waiting card until 00:00.
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d{1,2}$/.test(value.trim())
        ? Number(value.trim())
        : NaN;
  return Number.isInteger(n) && n >= 0 && n <= 23 ? n : null;
}

/**
 * One answer in, one editable proposal out. A model that returns nonsense costs
 * the person nothing: every field is rebuilt here from scratch, and an
 * unparseable reply yields an empty proposal with a sentence that says so.
 */
export async function interpretTuningAnswer(opts: {
  gateway: LLMGateway;
  cfg: InstanceConfig;
  /** what the person said */
  transcript: string;
  /** the question they were answering, so one word ("Dane") lands in the right list */
  question: string;
  /** colleague names, so the model can spell a half-heard name correctly */
  teamNames?: string;
}): Promise<TuningProposal> {
  const { gateway, cfg, transcript, question, teamNames = "" } = opts;
  const raw = await gateway.complete({
    system: buildTuningSystemPrompt(cfg, teamNames),
    prompt: JSON.stringify({ question, answer: transcript }),
    task: "extract",
  });
  const obj = parseJsonObject(raw);
  if (!obj) {
    return {
      ...EMPTY,
      summary: "I couldn't turn that into settings — try saying it again, or type it in.",
    };
  }
  // the same refusal the policy enforces on the way in (core/policy/prefs)
  const defer = cleanList(obj.defer).filter(isDeferrable);
  const role = typeof obj.role === "string" ? obj.role.trim().slice(0, MAX_ROLE) : "";
  const summary = typeof obj.summary === "string" ? obj.summary.trim().slice(0, MAX_SUMMARY) : "";
  return {
    people: cleanList(obj.people),
    focus: cleanList(obj.focus),
    channels: cleanList(obj.channels),
    defer,
    role: role || null,
    startHour: cleanHour(obj.startHour),
    summary,
  };
}
