import {
  DECISION_KEY_FIELD,
  decisionRoute,
  routesForProfile,
  type AiProviderProfile,
  type AiTask,
  type DecisionProvider,
  type DecisionRoute,
  type JudgeMode,
  type ModelRoute,
} from "@mission-control/config";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import type { Db } from "./client";
import { decryptJson, encryptJson } from "./crypto";
import * as t from "./schema";

/* ============================================================
 * Connection tokens (encrypted at rest) + app settings.
 * Sources: "gmail" | "slack" | "linear" | "ai" (ai = provider API
 * keys). DB-stored tokens win; env vars remain the fallback so
 * existing env-based setups keep working.
 * ============================================================ */

export type ConnectionSource = "gmail" | "slack" | "linear" | "ai";
export type TokenMap = Record<string, string>;

export async function saveConnection(
  db: Db,
  userId: string,
  source: ConnectionSource,
  tokens: TokenMap,
): Promise<void> {
  // merge over existing so partial updates don't wipe sibling fields
  const existing = await getConnectionTokens(db, userId, source);
  const merged: TokenMap = { ...(existing ?? {}) };
  for (const [k, v] of Object.entries(tokens)) {
    if (v === "") delete merged[k];
    else merged[k] = v;
  }
  const encrypted = encryptJson(merged);
  await db
    .insert(t.connections)
    .values({ userId, source, tokens: encrypted, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [t.connections.userId, t.connections.source],
      set: { tokens: encrypted, updatedAt: new Date() },
    });
}

export async function getConnectionTokens(
  db: Db,
  userId: string,
  source: ConnectionSource,
): Promise<TokenMap | null> {
  const rows = await db
    .select()
    .from(t.connections)
    .where(and(eq(t.connections.userId, userId), eq(t.connections.source, source)))
    .limit(1);
  if (!rows.length) return null;
  try {
    return decryptJson<TokenMap>(rows[0].tokens);
  } catch {
    return null; // key rotated / corrupt row — treat as disconnected
  }
}

export async function deleteConnection(
  db: Db,
  userId: string,
  source: ConnectionSource,
): Promise<void> {
  await db
    .delete(t.connections)
    .where(and(eq(t.connections.userId, userId), eq(t.connections.source, source)));
}

/* ---------- resolved credentials (DB first, env fallback) ---------- */

export interface ResolvedCredentials {
  gmail: TokenMap;
  slack: TokenMap;
  linear: TokenMap;
  ai: TokenMap; // openaiKey, anthropicKey, openrouterKey, typesafeKey
}

const ENV_FALLBACKS: Record<ConnectionSource, () => TokenMap> = {
  gmail: () =>
    compact({
      clientId: process.env.GOOGLE_OAUTH_CLIENT_ID,
      clientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
      refreshToken:
        process.env.GMAIL_REFRESH_TOKEN ?? process.env.GOOGLE_OAUTH_REFRESH_TOKEN,
    }),
  slack: () =>
    compact({
      userToken: process.env.SLACK_USER_TOKEN,
    }),
  linear: () =>
    compact({
      apiKey: process.env.LINEAR_API_KEY,
      accessToken: process.env.LINEAR_ACCESS_TOKEN,
    }),
  ai: () =>
    compact({
      openaiKey: process.env.OPENAI_API_KEY,
      anthropicKey: process.env.ANTHROPIC_API_KEY,
      // the judge (System One) reaches Jev through one of these two
      openrouterKey: process.env.OPENROUTER_API_KEY,
      typesafeKey: process.env.TYPESAFE_API_KEY,
    }),
};

function compact(map: Record<string, string | undefined>): TokenMap {
  return Object.fromEntries(
    Object.entries(map).filter(([, v]) => !!v),
  ) as TokenMap;
}

export async function resolveCredentials(
  db: Db,
  userId: string,
  opts: { envFallback?: boolean } = {},
): Promise<ResolvedCredentials> {
  // Personal-source env fallback (gmail/slack/linear tokens) belongs to the
  // instance OWNER only — a teammate must never inherit the owner's inbox.
  // The AI keys and the Gmail OAuth CLIENT (id/secret, org-level app) are
  // shared with everyone. Callers that know the config owner pass the flag;
  // OWNER_EMAIL env is the fallback authority for headless callers.
  const owner = (process.env.OWNER_EMAIL ?? "").toLowerCase();
  const personalFallback =
    opts.envFallback ?? (owner !== "" && userId.toLowerCase() === owner);
  // one round trip for all sources: /api/feed calls this on every poll
  const rows = await db
    .select()
    .from(t.connections)
    .where(eq(t.connections.userId, userId));
  const storedBySource = new Map<string, TokenMap>();
  for (const row of rows) {
    try {
      storedBySource.set(row.source, decryptJson<TokenMap>(row.tokens));
    } catch {
      /* key rotated / corrupt row — treat as disconnected */
    }
  }
  const out = {} as ResolvedCredentials;
  for (const source of ["gmail", "slack", "linear", "ai"] as const) {
    const stored = storedBySource.get(source) ?? {};
    let fallback: TokenMap;
    if (source === "ai") fallback = ENV_FALLBACKS.ai();
    else if (source === "gmail" && !personalFallback) {
      const { clientId, clientSecret } = ENV_FALLBACKS.gmail();
      fallback = compact({ clientId, clientSecret });
    } else fallback = personalFallback ? ENV_FALLBACKS[source]() : {};
    out[source] = { ...fallback, ...stored };
  }
  return out;
}

/** Which sources are usable (minimum credentials present). */
export function credentialsPresent(creds: ResolvedCredentials): Record<string, boolean> {
  return {
    gmail: !!(creds.gmail.clientId && creds.gmail.clientSecret && creds.gmail.refreshToken),
    slack: !!creds.slack.userToken,
    linear: !!(creds.linear.apiKey || creds.linear.accessToken),
  };
}

/** Masked preview for the UI — never returns full secrets. */
export function maskToken(v: string | undefined): string | null {
  if (!v) return null;
  if (v.length <= 8) return "····";
  return v.slice(0, 4) + "…" + v.slice(-4);
}

/* ---------- AI setup (provider profile + routing + keys) ---------- */

/** Legacy org-global routing row. Still read as the default for anyone who
 * has not saved their own routing yet, never written again. */
export const AI_ROUTING_KEY = "ai.routing";

/** Per-user routing key. API keys are already per-user (encrypted connections
 * row keyed on (userId, source)), so provider + model choice must be too:
 * a save to the global row would switch everybody's provider while their keys
 * stay their own. */
export function aiRoutingKeyFor(userId: string): string {
  return `${AI_ROUTING_KEY}:${userId.toLowerCase()}`;
}

export interface AiRoutingSetting {
  provider: AiProviderProfile;
  models?: Partial<Record<AiTask, string>>;
  /** the decision model (System One), which is not one of the tiers above */
  judge?: { mode?: JudgeMode; provider?: DecisionProvider; model?: string };
}

/** The judge's runtime setup: how far it may act, where it is called, and
 * whether a key for that path exists at all. */
export interface JudgeSetup {
  mode: JudgeMode;
  route: DecisionRoute;
  key?: string;
  /** a call can actually be made: the mode asks for it and a key is present */
  available: boolean;
}

export interface AiSetup {
  provider: AiProviderProfile;
  routes: Record<AiTask, ModelRoute>;
  keys: { anthropic?: string; openai?: string };
  /** the key for the ACTIVE provider is present */
  available: boolean;
  overrides: Partial<Record<AiTask, string>>;
  judge: JudgeSetup;
}

/** Active AI provider profile + per-task model overrides (app_settings)
 * + API keys (encrypted connections, env fallback). */
export async function resolveAiSetup(db: Db, userId: string): Promise<AiSetup> {
  /* This person's routing, falling back to the legacy org-global row so existing
   * installs keep their provider, in ONE query: nested getSetting calls would
   * always pay for both reads, and /api/feed resolves this on every poll. */
  const mineKey = aiRoutingKeyFor(userId);
  const rows = await db
    .select()
    .from(t.appSettings)
    .where(inArray(t.appSettings.key, [mineKey, AI_ROUTING_KEY]));
  const byKey = new Map(rows.map((r) => [r.key, r.value as unknown as AiRoutingSetting]));
  const routing: AiRoutingSetting =
    byKey.get(mineKey) ?? byKey.get(AI_ROUTING_KEY) ?? { provider: "anthropic" };
  const provider: AiProviderProfile =
    routing.provider === "openai" ? "openai" : "anthropic";
  const overrides = routing.models ?? {};
  const ai = {
    ...ENV_FALLBACKS.ai(),
    ...((await getConnectionTokens(db, userId, "ai")) ?? {}),
  };
  const keys = { anthropic: ai.anthropicKey, openai: ai.openaiKey };
  return {
    provider,
    routes: routesForProfile(provider, overrides),
    keys,
    available: provider === "openai" ? !!keys.openai : !!keys.anthropic,
    overrides,
    judge: judgeSetup(routing, ai),
  };
}

/** Mode + route + key for the decision model. Off unless someone has
 * explicitly turned it on: nothing about the product changes by deploying
 * this, only by choosing it. */
export function judgeSetup(routing: AiRoutingSetting, ai: TokenMap): JudgeSetup {
  const raw = routing.judge ?? {};
  const mode: JudgeMode = raw.mode === "on" ? "on" : raw.mode === "shadow" ? "shadow" : "off";
  const provider: DecisionProvider = raw.provider === "typesafe" ? "typesafe" : "openrouter";
  const route = decisionRoute(provider, raw.model);
  const key = ai[DECISION_KEY_FIELD[provider]];
  return { mode, route, ...(key ? { key } : {}), available: mode !== "off" && !!key };
}

/* ---------- app settings ---------- */

export async function getSetting<T>(db: Db, key: string, fallback: T): Promise<T> {
  const rows = await db
    .select()
    .from(t.appSettings)
    .where(eq(t.appSettings.key, key))
    .limit(1);
  if (!rows.length) return fallback;
  return rows[0].value as T;
}

/** Several settings by exact key, in one query. */
export async function getSettings<T>(db: Db, keys: string[]): Promise<Map<string, T>> {
  if (!keys.length) return new Map();
  const rows = await db.select().from(t.appSettings).where(inArray(t.appSettings.key, keys));
  return new Map(rows.map((r) => [r.key, r.value as T]));
}

/** Every setting under one key prefix, in a single query. Reading N settings
 * with N getSetting calls is N round trips — over a serverless connection that
 * turns a per-item bookkeeping read into seconds of sync time. */
export async function getSettingsByPrefix<T>(
  db: Db,
  prefix: string,
): Promise<Map<string, T>> {
  const rows = await db
    .select()
    .from(t.appSettings)
    .where(like(t.appSettings.key, likePrefix(prefix)));
  return new Map(rows.map((r) => [r.key, r.value as T]));
}

/** A LIKE pattern matching keys that START WITH `prefix`, literally.
 *
 * Every settings key carries an email, and `_` is a LIKE wildcard: unescaped,
 * the prefix `judge:a_b@x.com:` also matches `judge:axb@x.com:…`, so one
 * person's prefix read could pull in, and a prefix delete could remove,
 * another person's rows. Backslash is Postgres's default LIKE escape. */
export function likePrefix(prefix: string): string {
  return prefix.replace(/[\\%_]/g, (c) => `\\${c}`) + "%";
}

/* ---------- leases (overlap guard for background runs) ---------- */

/** Take a short-lived lease, or return false if someone else holds it.
 *
 * It is the sync cron's overlap guard: a run that outlives its interval (a
 * slow Gmail sweep, a stuck model call) would be joined by the next one, and
 * the two would double-ingest and double-pay for enrichment. Built on
 * app_settings so it needs no migration, and expiry-based so a crashed run
 * cannot wedge the lease forever. Best-effort by design: the write is a
 * single conditional upsert, so two racing runs cannot both win. */
export async function acquireLease(db: Db, key: string, ttlMs: number): Promise<boolean> {
  const now = Date.now();
  const rows = await db
    .insert(t.appSettings)
    .values({ key, value: { until: now + ttlMs }, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: t.appSettings.key,
      set: { value: { until: now + ttlMs }, updatedAt: new Date() },
      // only steal a lease that has expired
      setWhere: sql`coalesce((${t.appSettings.value}->>'until')::bigint, 0) < ${now}`,
    })
    .returning({ key: t.appSettings.key });
  return rows.length > 0;
}

export async function releaseLease(db: Db, key: string): Promise<void> {
  await deleteSettings(db, [key]);
}

/** Remove settings rows by exact key. The way to "reset" per-item
 * bookkeeping: a row rewritten to zero is still a row, and prefix readers
 * load every one of them on every sync. */
export async function deleteSettings(db: Db, keys: string[]): Promise<void> {
  if (!keys.length) return;
  await db.delete(t.appSettings).where(inArray(t.appSettings.key, keys));
}

/** What a person has seen: `since` is when the map was started (a card
 * without a mark counts as seen if nothing happened on it after that), and
 * `ids` holds, per card, the `ts` of the version they last looked at. */
export interface SeenMap {
  since: number;
  ids: Record<string, number>;
}

/** Record that the person looked at one card as of its `ts`, in one statement.
 * Walking the list with A/E sends these back to back, and a read-modify-write
 * would lose marks to each other. Marks for cards older than `keepAfter` drop
 * out on the way, so the map stays about the size of the feed, and `since`
 * rises to `keepAfter`. A first call creates the map with `since` = now. */
export async function markSeen(db: Db, key: string, itemId: string, ts: number, keepAfter: number): Promise<void> {
  const value: SeenMap = { since: Date.now(), ids: { [itemId]: ts } };
  await db
    .insert(t.appSettings)
    .values({ key, value: value as unknown as Record<string, unknown>, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: t.appSettings.key,
      set: {
        // since moves up to the cutoff with the marks it drops: an old card
        // that lost its mark must still count as seen, or a ticket open for
        // months would turn "new" again on every pass
        value: sql`jsonb_build_object(
          'since', to_jsonb(greatest(coalesce((${t.appSettings.value}->>'since')::numeric, (excluded.value->>'since')::numeric), ${keepAfter}::numeric)),
          'ids', (select coalesce(jsonb_object_agg(e.k, e.v), '{}'::jsonb)
                  from jsonb_each(coalesce(${t.appSettings.value}->'ids', '{}'::jsonb) || (excluded.value->'ids')) as e(k, v)
                  where e.k = ${itemId} or (e.v #>> '{}')::numeric > ${keepAfter}))`,
        updatedAt: new Date(),
      },
    });
}

/** Start a person's seen map if there is none: from now on, a card counts as
 * new when something happens on it after this moment. */
export async function startSeen(db: Db, key: string, since: number): Promise<void> {
  const value: SeenMap = { since, ids: {} };
  await db
    .insert(t.appSettings)
    .values({ key, value: value as unknown as Record<string, unknown>, updatedAt: new Date() })
    .onConflictDoNothing({ target: t.appSettings.key });
}

export async function setSetting(
  db: Db,
  key: string,
  value: Record<string, unknown>,
): Promise<void> {
  await db
    .insert(t.appSettings)
    .values({ key, value, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: t.appSettings.key,
      set: { value, updatedAt: new Date() },
    });
}
