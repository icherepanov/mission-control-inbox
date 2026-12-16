import { z } from "zod";
import { companyConfig } from "./company.config";
import { demoConfig } from "./demo.config";

/* ============================================================
 * Who this instance belongs to: the owner, the company, the team,
 * and the words that decide how mail and tickets are treated.
 *
 * Three layers, later ones win:
 *   1. config/src/company.config.ts — the file you edit (or the
 *      demo team, when INSTANCE_CONFIG=demo)
 *   2. COMPANY_CONFIG — the same shape as JSON in an env var, for
 *      people who deploy a public fork and don't want to commit
 *      names
 *   3. single env vars: OWNER_EMAIL, OWNER_NAME, OWNER_ROLE,
 *      COMPANY_NAME, LINEAR_TRIAGE_TEAM
 *
 * The result is validated once and cached. This module is bundled
 * into the middleware too, so it must not touch the file system.
 * ============================================================ */

const isRegex = (s: string): boolean => {
  try {
    new RegExp(s, "i");
    return true;
  } catch {
    return false;
  }
};

/** "Work like this goes to this person." */
export const RouteRuleSchema = z.object({
  /** case-insensitive regular expression, tested against the label or the
   * project name ("^seo$", "billing|payments") */
  match: z.string().min(1).refine(isRegex, "match must be a valid regular expression"),
  /** who gets it: an email, or the name as Linear shows it */
  owner: z.string().min(1),
  /** the reason shown on the card ("SEO goes to Cory"); written for you when absent */
  why: z.string().optional(),
});

export const InstanceConfigSchema = z.object({
  owner: z.object({
    email: z.string().email(),
    name: z.string(),
    firstName: z.string(),
    role: z.string(),
    company: z.string(),
    /** your Slack member id (profile → ⋮ → Copy member ID); the Connections
     * screen fills it in for everyone who connects Slack there */
    slackUserId: z.string().optional(),
    /** only when your Linear account uses another address */
    linearUserEmail: z.string().optional(),
  }),
  /** one line for the AI prompts: "Dane=CEO, Jordan=engineering, …" */
  teamNames: z.string(),
  /** people whose mail is never cleared and always ranks high: emails or names */
  vips: z.array(z.string()),
  /** teammates' first names, lowercase */
  team: z.array(z.string()),
  /** partners and customers by name: mail that mentions them is never cleared */
  bizdevKeywords: z.array(z.string()),
  /** senders that are machines: matched as a substring of the address */
  autoSenders: z.array(z.string()),
  /** subjects that are routine notifications */
  autoSubjects: z.array(z.string()),
  securityKeywords: z.array(z.string()),
  /** who usually takes which kind of ticket. Labels are tried first (they
   * describe the work), then the project. Nothing here: every triage ticket
   * asks you, and the AI routing suggestion still works. */
  routing: z.object({
    labels: z.array(RouteRuleSchema).default([]),
    projects: z.array(RouteRuleSchema).default([]),
  }),
  linear: z.object({
    /** the team whose Triage queue you route: its KEY ("ENG"), which survives
     * a rename. Empty = you don't route a queue, and that lane is off. */
    triageTeam: z.string(),
    triageStatus: z.string(),
    /** labels grooming never moves out of Triage */
    keepInTriageLabels: z.array(z.string()),
    lookbackDays: z.number(),
  }),
  slack: z.object({ lookbackDays: z.number() }),
  /** language the briefs are written in */
  language: z.string(),
  freshHours: z.number(),
  snoozeHour: z.number(),
});
export type InstanceConfig = z.infer<typeof InstanceConfigSchema>;
export type RouteRule = z.infer<typeof RouteRuleSchema>;

/** What you write in company.config.ts or COMPANY_CONFIG: every field is
 * optional, and a missing one takes the default below. */
export type CompanyConfig = {
  owner?: Partial<InstanceConfig["owner"]>;
  routing?: Partial<InstanceConfig["routing"]>;
  linear?: Partial<InstanceConfig["linear"]>;
  slack?: Partial<InstanceConfig["slack"]>;
} & Partial<Omit<InstanceConfig, "owner" | "routing" | "linear" | "slack">>;

/** Defaults that hold at any company. The word lists describe what common
 * tools send, not what any one team does. */
const DEFAULTS: InstanceConfig = {
  owner: {
    // example.com can never sign in with Google, so an instance nobody
    // configured lets nobody in
    email: "owner@example.com",
    name: "Owner",
    firstName: "Owner",
    role: "team lead",
    company: "Your company",
  },
  teamNames: "",
  vips: [],
  team: [],
  bizdevKeywords: [],
  autoSenders: [
    "gemini-notes@", "meetings-noreply@", "notification@slack", "no-reply",
    "noreply", "notifications@", "invoice+", "upcoming-invoice",
    "calendar-notification", "drive-shares-noreply", "drive-shares-dm-noreply",
    // Figma sends comments/mentions/ready-for-dev only from this domain, under
    // the commenter's display name — a relay, never a person
    "@email.figma.com",
    // bulk / newsletter / automated-report senders. Deliberately NOT "alerts@"
    // / "@mail." / "@email." — those pull genuine fraud, account-hold, uptime
    // and dunning mail into the AUTO net. The NO_AUTO_READ deny-list is the
    // safety backstop, but the sender net is kept to clearly-bulk patterns.
    "updates@", "@send.", "newsletter@", "marketing@", "digest@",
    "postmaster@", "do-not-reply",
  ],
  autoSubjects: [
    "accepted:", "declined:", "tentatively accepted", "updated invitation",
    "proposed new time", "your receipt", "subscription will renew",
    "has been recharged", "billing summary", "free usage complete",
    "welcome to", "notes:", "problem with the notes",
    // newsletters / routine reports. NOT "your invoice" / "payment received" /
    // "weekly digest" — those hide real invoices, billing replies and human
    // notes sent from bulk-looking aliases. Receipts stay covered by the
    // existing "your receipt".
    "newsletter", "postmaster",
    // routine account/login notifications — kept out of the main feed as FYI
    // noise. These are NEVER auto-read/resolved in Gmail (see NO_AUTO_READ in
    // packages/core/src/policy/auto-read-words.ts): a real account-takeover
    // alert looks exactly like a routine sign-in, so it stays unread and
    // recoverable in the AUTO pile. Specific phrasings only, to avoid matching
    // ordinary prose subjects.
    "new login", "new sign-in", "new sign in", "new device", "was this you",
    "sign-in from", "sign in from", "login from", "new device signed in",
    "verification code", "your security code", "email verification",
  ],
  securityKeywords: [
    "vulnerability", "security notice", "kernel", "breach", "compromised", "cve-",
  ],
  routing: { labels: [], projects: [] },
  linear: { triageTeam: "", triageStatus: "Triage", keepInTriageLabels: [], lookbackDays: 7 },
  slack: { lookbackDays: 3 },
  language: "English",
  freshHours: 24,
  snoozeHour: 9,
};

function layer(base: InstanceConfig, over: CompanyConfig): InstanceConfig {
  return {
    ...base,
    ...over,
    owner: { ...base.owner, ...over.owner },
    routing: { ...base.routing, ...over.routing },
    linear: { ...base.linear, ...over.linear },
    slack: { ...base.slack, ...over.slack },
  };
}

type Env = Record<string, string | undefined>;

function fromJson(raw: string | undefined): CompanyConfig {
  if (!raw?.trim()) return {};
  try {
    const v: unknown = JSON.parse(raw);
    if (v && typeof v === "object" && !Array.isArray(v)) return v as CompanyConfig;
  } catch {
    // the message below says it better than a JSON parser does
  }
  throw new Error("COMPANY_CONFIG is not a JSON object. See config/src/company.config.ts for the fields.");
}

/** The single env vars. Only the ones that are set say anything. */
function fromVars(env: Env): CompanyConfig {
  const name = env.OWNER_NAME?.trim();
  const owner = {
    ...(env.OWNER_EMAIL?.trim() ? { email: env.OWNER_EMAIL.trim().toLowerCase() } : {}),
    ...(name ? { name, firstName: name.split(/\s+/)[0]! } : {}),
    ...(env.OWNER_ROLE?.trim() ? { role: env.OWNER_ROLE.trim() } : {}),
    ...(env.COMPANY_NAME?.trim() ? { company: env.COMPANY_NAME.trim() } : {}),
  };
  const triageTeam = env.LINEAR_TRIAGE_TEAM?.trim();
  return { owner, ...(triageTeam ? { linear: { triageTeam } } : {}) };
}

/** Build the config from its layers. Exported for tests; the app calls
 * getInstanceConfig(). */
export function buildInstanceConfig(file: CompanyConfig, env: Env = {}): InstanceConfig {
  const merged = [file, fromJson(env.COMPANY_CONFIG), fromVars(env)].reduce(layer, DEFAULTS);
  const parsed = InstanceConfigSchema.safeParse(merged);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(`Company config: ${first?.path.join(".") ?? "?"}: ${first?.message ?? "invalid"}`);
  }
  return parsed.data;
}

let cached: InstanceConfig | null = null;

export function getInstanceConfig(): InstanceConfig {
  // each variable is named in full: Next replaces `process.env.NAME` when it
  // bundles the middleware, and a computed lookup would read undefined there
  cached ??= buildInstanceConfig(isDemo() ? demoConfig : companyConfig, {
    COMPANY_CONFIG: process.env.COMPANY_CONFIG,
    OWNER_EMAIL: process.env.OWNER_EMAIL,
    OWNER_NAME: process.env.OWNER_NAME,
    OWNER_ROLE: process.env.OWNER_ROLE,
    COMPANY_NAME: process.env.COMPANY_NAME,
    LINEAR_TRIAGE_TEAM: process.env.LINEAR_TRIAGE_TEAM,
  });
  return cached;
}

/** The fictional team the seed data and the browser tests use. */
export function isDemo(): boolean {
  return process.env.INSTANCE_CONFIG === "demo";
}

/** Nobody has said who owns this instance yet (the sign-in page says so). */
export function ownerIsUnset(cfg: InstanceConfig = getInstanceConfig()): boolean {
  return cfg.owner.email === DEFAULTS.owner.email;
}

/* ---------- who may sign in by domain ---------- */

/** Mailbox providers anyone can join. An owner on one of these must not open
 * the instance to every other address there. */
const PUBLIC_MAILBOX = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com",
  "yahoo.com", "ymail.com", "icloud.com", "me.com", "mac.com", "aol.com", "proton.me",
  "protonmail.com", "pm.me", "gmx.com", "gmx.de", "gmx.net", "web.de", "mail.com",
  "zoho.com", "fastmail.com", "hey.com", "yandex.ru", "yandex.com", "mail.ru", "qq.com", "163.com",
]);

/**
 * The email domain whose people may sign in without an invitation, or "" for
 * nobody. ALLOWED_EMAIL_DOMAIN decides; unset, it is the owner's own domain,
 * unless that is a public mailbox provider.
 */
export function allowedEmailDomain(
  explicit: string | undefined = process.env.ALLOWED_EMAIL_DOMAIN,
  ownerEmail: string = getInstanceConfig().owner.email,
): string {
  const set = explicit?.trim().toLowerCase().replace(/^@/, "");
  if (set) return set;
  const own = ownerEmail.split("@")[1]?.toLowerCase() ?? "";
  return PUBLIC_MAILBOX.has(own) ? "" : own;
}

/** Is this address on the allowed domain? Never true when there is none. */
export function onAllowedDomain(email: string, domain = allowedEmailDomain()): boolean {
  return domain !== "" && email.trim().toLowerCase().endsWith("@" + domain);
}
