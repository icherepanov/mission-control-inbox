import { z } from "zod";
import type { RuleSet } from "../contracts";
import { lower } from "../text";

/* ============================================================
 * Personal preferences, layered over the org ruleset.
 *
 * A teammate never writes a `rules` row: saving one detaches them
 * from the lists that ship with the app forever (getActiveRuleSet
 * only falls back to the seed while a person has no row of their
 * own). So what a person legitimately owns about their OWN feed
 * lives in user_profiles.prefs and is merged in here.
 *
 * This function is also the gate: PUT /api/profile accepts any
 * jsonb, and everything it is not allowed to set dies right here.
 *
 * The asymmetry is deliberate. A personal setting may RAISE what
 * this person sees (their people, their projects, their channels)
 * and may lower the rest a little, but it can never file anything
 * away: nothing here sets `auto`, and the defer list is a small
 * subtraction that leaves an item in the queue.
 * ============================================================ */

/** Sources whose inbox Mission Control can clear on a person's behalf —
 * marking notifications read there because the app took them over (they
 * became cards) or because a named rule says they need nothing. */
export const AUTO_CLEAR_SOURCES = ["linear", "gmail"] as const;
export type AutoClearSource = (typeof AUTO_CLEAR_SOURCES)[number];
export type AutoClearPrefs = Partial<Record<AutoClearSource, boolean>>;

export interface UserPrefs {
  /** OPT-IN, per source: may the app mark things read in this person's own
   * inbox? Absent means "never asked", and nothing is written until they
   * switch it on (autoClearEnabled). */
  autoClear?: AutoClearPrefs;
  /** may the app move not-ready tickets (subtasks, no priority) out of the
   * Linear triage team's Triage into its Backlog on every sweep? Opt-in,
   * like autoClear: it moves tickets other people see. */
  triageGroom?: boolean;
  /** senders this person always wants first — added to, never replacing, the org list */
  vips?: string[];
  /** what hour "tomorrow" means for them (0-23) */
  snoozeHour?: number;
  /** projects and topics they are driving right now */
  focus?: string[];
  /** Slack channels they actually work in ("war-room", with or without the #) */
  channels?: string[];
  /** topics they said can wait — a nudge down the queue, never a hide */
  defer?: string[];
  /** when they last went through the tuning flow (epoch ms) */
  tunedAt?: number;
  /** how they answered: by voice or by typing */
  tunedBy?: "voice" | "form";
}

/** A 1-2 character entry would match almost every address: `anyIn` is a
 * substring test, so "ma" boosts marketing@, max@, gmail-anything. */
const MIN_ENTRY_LENGTH = 3;
/** A boost list long enough to boost everything boosts nothing. */
const MAX_VIPS = 50;
/** The personal lists are answers to one question each, not inventories. */
const MAX_PERSONAL = 25;

/** Clean, deduped, length-checked entries — the shape every list here needs. */
function cleanList(value: unknown, cap: number, seed: string[] = []): string[] {
  if (!Array.isArray(value)) return seed;
  const seen = new Set(seed.map((v) => lower(v).trim()));
  const out = [...seed];
  for (const raw of value) {
    if (typeof raw !== "string") continue;
    // "#war-room" and "war-room" are the same channel; sourceMeta stores it bare
    const entry = raw.trim().replace(/^#/, "").trim();
    const key = lower(entry);
    if (entry.length < MIN_ENTRY_LENGTH || seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
    if (out.length >= cap) break;
  }
  return out;
}

/**
 * Words that can never end up on a "this can wait" list, whoever typed them.
 *
 * Parking "invoice" or "outage" is how a person stops seeing the mail that costs
 * the company money — and unlike the security keywords, the policy has no
 * deterministic floor that catches every phrasing of an invoice or an incident.
 * The interview refuses to propose these; this refuses to STORE them, which
 * also covers the chip somebody types by hand and any row already saved.
 */
export const NEVER_DEFER = [
  "security", "breach", "vulnerability", "cve", "phish", "fraud", "password",
  "invoice", "payment", "payout", "billing", "refund", "chargeback",
  "legal", "contract", "compliance", "gdpr",
  "outage", "incident", "downtime",
];

/**
 * One personal list, cleaned the way the merge will clean it: trimmed, "#"
 * dropped, deduped case-insensitively, short entries gone, and for a defer list
 * the never-park words removed.
 *
 * The UI needs this before it shows chips. A stored entry the schema refuses
 * ("invoice", or a two-character word) would render as an editable chip that
 * makes the whole save 400, losing everything else typed with it.
 */
export function cleanPersonalList(value: unknown, kind: "defer" | "other" = "other"): string[] {
  const out = cleanList(value, MAX_PERSONAL);
  return kind === "defer" ? out.filter(isDeferrable) : out;
}

/** Is this entry safe to park? */
export function isDeferrable(entry: string): boolean {
  const t = lower(entry);
  return !NEVER_DEFER.some((bad) => t.includes(bad));
}

function pickHour(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 23
    ? value
    : fallback;
}

/* ---------- the boundary ----------
 * applyUserPrefs ignores whatever it should not honour. Silent ignoring is
 * fine for safety and terrible for the person: a client bug that sends `team`
 * would look like it worked. So the write side validates the shape, and an org-only
 * key is an error rather than a shrug. */

/** Keys that decide what a COLLEAGUE sees. They come from the instance config
 * and the active ruleset, never from a personal profile write. */
export const ORG_ONLY_PREFS = [
  "team",
  "autoSenders",
  "autoSubjects",
  "securityKeywords",
  "bizdevKeywords",
  "freshHours",
  "mutes",
  "ladder",
  "version",
] as const;

/** Org-only keys present in a personal patch, so the route can answer 400
 * instead of quietly dropping them. Runs on the RAW body: zod strips unknown
 * keys before anyone can look at them. */
export function orgKeysIn(prefs: unknown): string[] {
  if (!prefs || typeof prefs !== "object") return [];
  const keys = new Set(Object.keys(prefs as Record<string, unknown>));
  return ORG_ONLY_PREFS.filter((k) => keys.has(k));
}

/** The zod shape of a personal patch. Generous where applyUserPrefs is strict:
 * this only rejects what is malformed, the real caps live in the merge above. */
/** the same floor applyUserPrefs enforces, checked after a leading "#" so
 * "#ai" is refused too — otherwise the write succeeded and the entry did nothing */
const longEnough = (s: string) => s.trim().replace(/^#/, "").trim().length >= MIN_ENTRY_LENGTH;
const Entry = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine(longEnough, `must be at least ${MIN_ENTRY_LENGTH} characters to match anything`);

export const UserPrefsPatchSchema = z.object({
  vips: z.array(Entry).max(60).optional(),
  focus: z.array(Entry).max(40).optional(),
  channels: z.array(Entry).max(40).optional(),
  defer: z
    .array(
      Entry
        // said out loud at the boundary: silently dropping "invoice" would look
        // like it worked and quietly not work
        .refine(isDeferrable, "cannot be parked: security, money, legal or an outage"),
    )
    .max(40)
    .optional(),
  // null = "use the workspace default again", which an empty field must mean
  snoozeHour: z.number().int().min(0).max(23).nullable().optional(),
  tunedAt: z.number().int().positive().optional(),
  tunedBy: z.enum(["voice", "form"]).optional(),
  autoClear: z
    .object({ linear: z.boolean().optional(), gmail: z.boolean().optional() })
    .strict()
    .optional(),
  triageGroom: z.boolean().optional(),
});

/**
 * May the app write read-marks into this person's `source` inbox?
 *
 * Only when they said so. An inbox that marks itself read before its owner
 * asked for it is how @mentions get missed, so the default is OFF
 * for everyone, the instance owner included. The policy still ranks and
 * groups; it just never touches the source.
 */
export function autoClearEnabled(source: AutoClearSource, prefs: unknown): boolean {
  const bag =
    prefs && typeof prefs === "object"
      ? (prefs as { autoClear?: unknown }).autoClear
      : undefined;
  const v =
    bag && typeof bag === "object" ? (bag as Record<string, unknown>)[source] : undefined;
  return v === true;
}

/** Triage grooming, resolved like autoClear: off until the person turns it on. */
export function triageGroomEnabled(prefs: unknown): boolean {
  const v = prefs && typeof prefs === "object" ? (prefs as { triageGroom?: unknown }).triageGroom : undefined;
  return v === true;
}

/** The whole per-source map, resolved the same way. */
export function resolveAutoClear(prefs: unknown): Record<AutoClearSource, boolean> {
  return {
    linear: autoClearEnabled("linear", prefs),
    gmail: autoClearEnabled("gmail", prefs),
  };
}

/**
 * The ruleset this person's feed is actually scored with: the org lists, plus
 * their own people (union), their own projects and channels (boosts), their own
 * "this can wait" list (a bounded subtraction) and their own day start.
 *
 * Everything else in prefs — including `autoSenders`, `autoSubjects` and `team`,
 * which decide what gets filed away or boosted for a colleague — is ignored on
 * purpose. Those move only through the owner, because getting one wrong hides a
 * person's mail.
 */
export function applyUserPrefs(rules: RuleSet, prefs: unknown): RuleSet {
  if (!prefs || typeof prefs !== "object") return rules;
  const p = prefs as Record<string, unknown>;
  return {
    ...rules,
    vips: cleanList(p.vips, MAX_VIPS, rules.vips),
    snoozeHour: pickHour(p.snoozeHour, rules.snoozeHour),
    focusKeywords: cleanList(p.focus, MAX_PERSONAL, rules.focusKeywords),
    focusChannels: cleanList(p.channels, MAX_PERSONAL, rules.focusChannels),
    // NEVER_DEFER is applied HERE, not in the interview: a chip typed by hand,
    // a direct PUT, and an older stored row all pass through here
    deferKeywords: cleanList(p.defer, MAX_PERSONAL, rules.deferKeywords).filter(isDeferrable),
  };
}
