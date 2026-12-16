import { getInstanceConfig, seedRuleSet, type InstanceConfig } from "@mission-control/config";
import { syncHealthKey, syncLastKey } from "@/lib/settings-keys";
import {
  applyUserPrefs,
  type AdapterContext,
  type RuleSet,
  type SourceAdapter, resolveAutoClear, type AutoClearSource } from "@mission-control/core";
import {
  acquireLease,
  credentialsPresent,
  enrichPending,
  getActiveRuleSet,
  getDb,
  getMutes,
  getSetting,
  getUserProfile,
  judgePending,
  loadAppliedJudgeSignals,
  type JudgeResult,
  type UserProfile,
  releaseLease,
  resolveCredentials,
  schema,
  setSetting,
  sweepSource,
  type Db,
  type ResolvedCredentials,
  type SweepResult,
} from "@mission-control/db";
import { and, eq } from "drizzle-orm";
import { jsonError, notFound } from "@/lib/http";
import { mergeSourceHealth } from "@/lib/source-health";
import { slackUserIdFor } from "@/lib/slack-identity";

/** what to say when a card belongs to a different source than the route can
 * act on — one sentence the toast can show as-is */
const WRONG_SOURCE: Record<string, string> = {
  gmail: "not an email card",
  slack: "not a Slack card",
  linear: "not a Linear card",
};

/**
 * The prelude of every write-route: resolve credentials, refuse when the
 * source is not connected. Throws a Response; withSession converts a thrown
 * Response into the reply, same as loadOwnedItem below. `message` is explicit
 * because the wording differs per route ("Gmail not connected" vs "Google is
 * not connected") and Stage renders it straight into a toast.
 */
export async function requireConnectedSource(
  userId: string,
  source: string,
  message: string,
): Promise<{ db: Db; creds: ResolvedCredentials }> {
  const db = getDb();
  const creds = await loadCredentials(db, userId);
  if (!sourceStatus(creds)[source]) throw jsonError(message, 400);
  return { db, creds };
}

/**
 * The card row, scoped to its owner — the lookup every action route starts
 * with. Throws the Response that withSession converts into the reply: 404 when
 * the id is not this user's, 400 when it belongs to another source.
 *
 * Pass `expectedSource` on every route that acts on one source: without it a
 * `gmail:` id reaches a Linear call, and the toast shows a raw Linear 422
 * instead of one clear sentence.
 */
export async function loadOwnedItem(
  db: Db,
  userId: string,
  itemId: string,
  expectedSource?: string,
) {
  const rows = await db
    .select()
    .from(schema.items)
    .where(and(eq(schema.items.userId, userId), eq(schema.items.id, itemId)))
    .limit(1);
  const row = rows[0];
  if (!row) throw notFound();
  if (expectedSource && row.source !== expectedSource) {
    throw jsonError(WRONG_SOURCE[expectedSource] ?? `not a ${expectedSource} card`, 400);
  }
  return row;
}

export function services() {
  const db = getDb();
  const cfg = getInstanceConfig();
  return { db, cfg };
}

/** Per-person config: org-level settings from the instance config, with
 * the person's identity + prefs overlaid from their profile. The instance
 * owner without a profile falls back to the baked-in config. The profile row
 * comes along, so every resolver after this reads it once. */
export async function resolveUserContext(
  db: Db,
  userId: string,
): Promise<{ cfg: InstanceConfig; profile: UserProfile | null }> {
  const profile = await getUserProfile(db, userId);
  return { cfg: configFromProfile(userId, profile), profile };
}

export async function resolveUserConfig(db: Db, userId: string): Promise<InstanceConfig> {
  return configFromProfile(userId, await getUserProfile(db, userId));
}

/** How the prompts call someone who has not said what they do. */
const TEAMMATE_ROLE = "a team member";

function configFromProfile(userId: string, profile: UserProfile | null): InstanceConfig {
  const base = getInstanceConfig();
  if (!profile) {
    if (userId.toLowerCase() === base.owner.email.toLowerCase()) return base;
    // signed in, not yet onboarded — minimal identity so nothing crashes
    const first = userId.split(/[@.]/)[0];
    return {
      ...base,
      owner: {
        ...base.owner,
        email: userId,
        name: first,
        firstName: first,
        role: TEAMMATE_ROLE,
        slackUserId: undefined,
        linearUserEmail: userId,
      },
    };
  }
  const isOwner = userId.toLowerCase() === base.owner.email.toLowerCase();
  return {
    ...base,
    owner: {
      ...base.owner,
      email: userId,
      name: profile.name,
      firstName: profile.firstName,
      // the owner's title never stands in for a teammate's: it reaches every prompt
      role: profile.role || (isOwner ? base.owner.role : TEAMMATE_ROLE),
      // the owner's baked-in identity fields survive an incomplete profile
      slackUserId: profile.slackUserId ?? (isOwner ? base.owner.slackUserId : undefined),
      linearUserEmail: profile.linearUserEmail ?? (isOwner ? base.owner.linearUserEmail : userId),
    },
    // Lists are NOT overlaid here: prefs that replaced vips/autoSenders/
    // autoSubjects wholesale could silence a whole source with one stray key.
    // loadRules unions the one list a person may add to (vips) and ignores the
    // rest. See policy/prefs.ts.
  };
}

/** Active RuleSet = the org ruleset (stored or seed) + this person's mutes +
 * their own preferences layered on top.
 *
 * Every consumer goes through here — the feed AND the Gmail auto-read veto
 * floor (lib/autoresolve.ts) — which is why the personal overlay lives here and
 * not in resolveUserConfig: that one only feeds seedRuleSet, so it reaches
 * nobody who has a saved ruleset of their own.
 *
 * Pass `cfg` when the caller already resolved it: otherwise this re-reads the
 * profile, and the feed poll would fetch it twice per request. */
export async function loadRules(
  userId: string,
  cfg?: InstanceConfig,
  /** the profile row the caller already read — pass it and this reads none */
  knownProfile?: UserProfile | null,
): Promise<RuleSet> {
  const db = getDb();
  const resolved = cfg ?? (await resolveUserConfig(db, userId));
  const [base, mutes, profile] = await Promise.all([
    getActiveRuleSet(db, seedRuleSet(resolved), userId),
    getMutes(db, userId),
    knownProfile !== undefined ? Promise.resolve(knownProfile) : getUserProfile(db, userId),
  ]);
  return applyUserPrefs({ ...base, mutes }, profile?.prefs);
}

/** Credentials: encrypted connections table first; env fallback only for
 * the instance owner's personal sources (AI keys shared org-wide). */
export async function loadCredentials(db: Db, userId: string): Promise<ResolvedCredentials> {
  const owner = getInstanceConfig().owner.email.toLowerCase();
  return resolveCredentials(db, userId, { envFallback: userId.toLowerCase() === owner });
}

/** Which source inboxes this person lets the app clear: the ones they switched
 * on, nothing else. */
export function userAutoClear(profile: UserProfile | null): Record<AutoClearSource, boolean> {
  return resolveAutoClear(profile?.prefs);
}

export function adapterContext(
  creds: ResolvedCredentials,
  cfg: InstanceConfig,
  /** omitted = NO external read-marks (the adapters' own safe default) */
  autoClear?: AdapterContext["autoClear"],
): AdapterContext {
  return {
    ...(autoClear ? { autoClear } : {}),
    userId: cfg.owner.email,
    config: {
      owner: {
        email: cfg.owner.email,
        name: cfg.owner.name,
        firstName: cfg.owner.firstName,
        slackUserId: cfg.owner.slackUserId,
        linearUserEmail: cfg.owner.linearUserEmail,
      },
      linear: cfg.linear,
      slack: cfg.slack,
      freshHours: cfg.freshHours,
    },
    credentials: {
      ...creds.gmail,
      ...creds.slack,
      ...creds.linear,
    },
  };
}

/** Per-user adapter context in one call (routes use this). Pass creds
 * you already resolved to avoid a second connections round trip. */
export async function userAdapterContext(
  db: Db,
  userId: string,
  creds?: ResolvedCredentials,
): Promise<AdapterContext> {
  const [resolved, { cfg, profile }] = await Promise.all([
    creds ? Promise.resolve(creds) : loadCredentials(db, userId),
    resolveUserContext(db, userId),
  ]);
  return adapterContext(resolved, cfg, userAutoClear(profile));
}

/** Which sources have usable credentials (Settings/Connections status). */
export function sourceStatus(creds: ResolvedCredentials): Record<string, boolean> {
  return credentialsPresent(creds);
}

/** Construct all sources whose credentials are present, for ONE user.
 * Adapters are resolved lazily so a missing SDK/credential only skips
 * that source. */
export async function buildSources(
  db: Db,
  userId: string,
  only?: string[],
  /** pass the cfg the caller already resolved — same convention as loadRules;
   * without it every sync pass read the same user_profiles row twice */
  cfg?: InstanceConfig,
  /** the profile row the caller already read (null = none); undefined = read it */
  profile?: UserProfile | null,
  /** the credentials the caller already loaded */
  knownCreds?: ResolvedCredentials,
): Promise<SourceAdapter[]> {
  const creds = knownCreds ?? (await loadCredentials(db, userId));
  let resolvedCfg = cfg;
  let resolvedProfile = profile;
  if (!resolvedCfg || resolvedProfile === undefined) {
    const uc = await resolveUserContext(db, userId);
    resolvedCfg ??= uc.cfg;
    resolvedProfile = resolvedProfile === undefined ? uc.profile : resolvedProfile;
  }
  const status = sourceStatus(creds);
  const want = (id: string) => !only || only.includes(id);
  // nobody has to type their Slack member id in: the token knows it
  if (status.slack && want("slack") && !resolvedCfg.owner.slackUserId) {
    const slackUserId = await slackUserIdFor(db, userId, creds.slack.userToken);
    if (slackUserId) resolvedCfg = { ...resolvedCfg, owner: { ...resolvedCfg.owner, slackUserId } };
  }
  // the per-user opt-in rides into every adapter: without it they write no
  // read-marks anywhere
  const ctx = adapterContext(creds, resolvedCfg, userAutoClear(resolvedProfile));
  const out: SourceAdapter[] = [];
  if (status.gmail && want("gmail")) {
    const { createGmailSource } = await import("@mission-control/adapter-gmail");
    out.push(createGmailSource(ctx));
  }
  if (status.slack && resolvedCfg.owner.slackUserId && want("slack")) {
    const { createSlackSource } = await import("@mission-control/adapter-slack");
    // Slack display names, remembered across sweeps: the adapter is rebuilt on
    // every sync, so without this each distinct author cost a users.info call
    // every ~60 seconds. Per-user key — Slack ids are workspace-scoped, and one
    // shared map would hand a teammate another workspace's names.
    const nameKey = `slack.names:${userId.toLowerCase()}`;
    const stored = await getSetting<{ names?: Record<string, string>; fetchedAt?: number }>(
      db,
      nameKey,
      {},
    );
    // A weekly refresh bounds how long a renamed teammate shows their old name
    // — which means keeping the ORIGINAL stamp when the seed is reused. Writing
    // Date.now() on every sweep would push the expiry forward forever and the
    // refresh would never fire.
    const seededAt = stored.fetchedAt ?? 0;
    const fresh = seededAt > Date.now() - 7 * 86_400_000;
    out.push(
      createSlackSource(ctx, {
        nameSeed: fresh ? (stored.names ?? {}) : {},
        onNamesLearned: (names) => {
          void setSetting(db, nameKey, {
            names,
            fetchedAt: fresh ? seededAt : Date.now(),
          }).catch(() => {});
        },
      }),
    );
  }
  if (status.linear && want("linear")) {
    const { createLinearSource } = await import("@mission-control/adapter-linear");
    out.push(createLinearSource(ctx));
  }
  return out;
}

/* ============================================================
 * The ingest pass
 * ============================================================ */

/** One lane's lease. A sweep of a single source, the enrich batch, or the Gmail
 * clearing pass each fit well inside this; a cron invocation that the platform
 * kills leaves it to expire before the next tick five minutes later. */
const LANE_LEASE_MS = 4 * 60_000;

import type { SourceHealthEntry } from "@/lib/types";
export type { SourceHealthEntry } from "@/lib/types";

export interface SyncPassResult {
  sweeps: (SweepResult | { adapterId: string; skipped: string })[];
  enrich: unknown;
  autoRead: number;
  /** Linear cards in the AUTO pile cleared here and archived in Linear */
  autoReadLinear?: number;
  sources: string[];
  aiProvider?: string;
  /** the judge pass, or absent when it is off / has no key */
  judge?: unknown;
  /** triage grooming, or absent when the switch is off / Linear did not sweep */
  groom?: unknown;
  /** lessons taken from cards this pass closed after the owner's own activity in the source */
  lessons?: number;
}

/**
 * Sweep → enrich → clear Gmail noise → stamp the freshness marker.
 *
 * ONE definition for both entry points: the header's Sync button
 * (/api/sync) and the cron (/api/cron/sync). Two copies of these steps would
 * let the button and the cron drift apart.
 *
 * Leases stay with the callers: the manual route releases in a `finally`,
 * the cron only on completion, and those semantics are deliberate.
 */
export async function runSyncPass(
  db: Db,
  userId: string,
  opts: { only?: string[] } = {},
): Promise<SyncPassResult> {
  const { only } = opts;
  /* @/lib/ai and @/lib/autoresolve stay DYNAMIC on purpose: making them static
   * would drag the whole enrichment chain into every route bundle that imports
   * services. */
  const [{ buildEnricher }, { autoReadGmailNoise, autoClearLinearNoise }, { buildJudgeRunner }] = await Promise.all([
    import("@/lib/ai"),
    import("@/lib/autoresolve"),
    import("@/lib/judge"),
  ]);
  /* Read once, used by every step below: the sweeps, enrichment and both
   * auto-clear passes all need the profile, the credentials and the ruleset,
   * and reading them per step costs about a dozen round trips on every pass. */
  const [{ cfg, profile }, creds] = await Promise.all([resolveUserContext(db, userId), loadCredentials(db, userId)]);
  const sources = await buildSources(db, userId, only, cfg, profile, creds);
  let rulesP: Promise<RuleSet> | undefined;
  const rulesOnce = () => (rulesP ??= loadRules(userId, cfg, profile));

  /* The lease is PER LANE, not per user.
   *
   * With one lock per user, the browser's own 60-second Slack tick, the most
   * frequent caller there is, would make the cron skip that user entirely: no
   * Gmail sweep, no enrichment, no Gmail clearing, for as long as the tab stays
   * open. A per-lane lease still prevents double ingest (two sweeps of the SAME
   * source at once) and lets everything else through. */
  const held: string[] = [];
  const take = async (lane: string): Promise<boolean> => {
    const key = `sync.lock:${userId.toLowerCase()}:${lane}`;
    if (!(await acquireLease(db, key, LANE_LEASE_MS))) return false;
    held.push(key);
    return true;
  };

  const sweeps: SyncPassResult["sweeps"] = [];
  // what this pass closes from here on is what the lessons below read
  const passStart = new Date(Date.now() - 1000);
  try {
    for (const source of sources) {
      if (!(await take(source.id))) {
        sweeps.push({ adapterId: source.id, skipped: "already sweeping" });
        continue;
      }
      sweeps.push(await sweepSource(db, source, userId));
    }
    /* Triage grooming rides the Linear lane (its lease is held): tickets that
     * are not ready to route leave Triage for Backlog. Off unless this person's
     * switch is on; never fails the sync. */
    let groom: unknown;
    if (held.some((k) => k.endsWith(":linear"))) {
      try {
        const { runTriageGroom } = await import("@/lib/triage-groom");
        const r = await runTriageGroom(db, userId);
        if (!("off" in r)) {
          groom =
            "error" in r
              ? r
              : { moved: r.moved.map((m) => `${m.identifier} (${m.reason})`), kept: r.kept, skipped: r.skipped.length };
        }
      } catch (e) {
        groom = { error: e instanceof Error ? e.message : String(e) };
      }
    }
    /* Cards the sweeps just closed because the owner handled them in the
     * source: their own answer, recorded like a review (assist.ts). Never fails
     * the sync. */
    let lessons = 0;
    try {
      const { learnFromExternalCloses } = await import("@/lib/assist");
      lessons = await learnFromExternalCloses(db, userId, passStart);
    } catch (e) {
      console.warn("[sync] lessons failed:", e instanceof Error ? e.message : e);
    }
    let enrich = null;
    const { enricher, setup } = await buildEnricher(db, userId, cfg);

    /* The judge runs BEFORE enrichment, and its answers feed it: which
     * automated mail no longer needs a brief, and what order the rest get
     * theirs in. Own lane, so a slow decisions endpoint cannot double up with
     * itself, and fully optional — no key or mode "off" and this is a no-op. */
    let judge: JudgeResult | { mode: string; skipped: string } | null = null;
    let judged: Awaited<ReturnType<typeof loadAppliedJudgeSignals>> = new Map();
    const judgeRunner = sources.length
      ? await buildJudgeRunner(setup, cfg, profile?.firstName).catch(() => null)
      : null;
    if (judgeRunner && (await take("judge"))) {
      judge = await judgePending(db, userId, judgeRunner, {
        mode: setup.judge.mode,
      }).catch((e: unknown) => ({
        judged: 0,
        calls: 0,
        pending: 0,
        error: e instanceof Error ? e.message : String(e),
      }));
    }
    /* Say why it did NOT run, rather than reporting nothing. A saved key with
     * the mode still off looks identical to "the feature is broken" from
     * outside, and the cron log is the only place that difference is visible
     * without the person's own session. */
    if (!judgeRunner && sources.length) {
      if (setup.judge.key && setup.judge.mode === "off") {
        judge = { mode: "off", skipped: "key saved, mode is off" };
      } else if (!setup.judge.key && setup.judge.mode !== "off") {
        judge = { mode: setup.judge.mode, skipped: `no ${setup.judge.route.provider} key saved` };
      }
    }
    if (setup.judge.mode === "on") {
      judged = await loadAppliedJudgeSignals(db, userId, "on").catch(() => new Map());
    }

    // with nothing connected there is nothing new to digest, so don't spend a
    // model call
    if (setup.available && sources.length && (await take("enrich"))) {
      enrich = await enrichPending(
        db,
        userId,
        enricher,
        await rulesOnce(),
        undefined,
        undefined,
        undefined,
        undefined,
        { judge: judged, autoClearGmail: userAutoClear(profile).gmail },
      );
    }
    // skip the Gmail noise pass on a Slack-only tick — keep it snappy
    const autoRead =
      (!only || only.includes("gmail")) && (await take("autoread"))
        ? await autoReadGmailNoise(db, userId, { creds, cfg, profile, rules: await rulesOnce(), judged }).catch(() => 0)
        : 0;
    // the Linear AUTO pile leaves Linear's inbox too (runs after enrichment,
    // so a fresh brief can still lift a card out of AUTO first)
    const autoReadLinear =
      (!only || only.includes("linear")) && (await take("autoread-linear"))
        ? await autoClearLinearNoise(db, userId, { creds, cfg, profile, rules: await rulesOnce(), judged }).catch(() => 0)
        : 0;
    // the freshness stamp the header chip reports ("synced 2m ago")
    await setSetting(db, syncLastKey(userId), { ts: Date.now() }).catch(() => {});
    /* Which sources are actually delivering. A dead credential must be visible:
     * otherwise the only symptom is cards that do not arrive, which looks like a
     * quiet day. Failures persist here per source, the feed serves them, and the
     * header shows them.
     *
     * MERGED, not replaced: the browser's 60-second tick sweeps only Slack, and
     * writing just that pass's outcome would wipe the Linear failure the cron
     * recorded. Each lane's entry changes only when that lane actually ran —
     * error on failure, gone on success, untouched when skipped or not asked. */
    try {
      const healthKey = syncHealthKey(userId);
      const health = await getSetting<Record<string, SourceHealthEntry>>(db, healthKey, {});
      await setSetting(db, healthKey, mergeSourceHealth(health, sweeps));
    } catch {
      /* health is telemetry — never fail the sync over it */
    }
    return {
      sweeps,
      enrich,
      autoRead,
      ...(autoReadLinear ? { autoReadLinear } : {}),
      sources: sources.map((s) => s.id),
      ...(setup.provider ? { aiProvider: setup.provider } : {}),
      ...(judge ? { judge } : {}),
      ...(groom ? { groom } : {}),
      ...(lessons ? { lessons } : {}),
    };
  } finally {
    // every lane this pass took, released even if it threw
    await Promise.all(held.map((key) => releaseLease(db, key).catch(() => {})));
  }
}
