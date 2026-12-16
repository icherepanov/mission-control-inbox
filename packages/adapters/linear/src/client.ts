/* ============================================================
 * Client plumbing shared by every module of this adapter: the tiny value
 * helpers (toMs/nameOf/lazy), the SDK construction with the sweep budget and
 * the notificationUpdate alias, and self-activity detection (webhook shapes).
 * ============================================================ */

import { notificationWrites } from "./resolved-client";
import { LinearClient } from "@linear/sdk";
import type { AdapterContext, SelfActivity } from "@mission-control/core";
import { personName } from "@mission-control/core";
import { sweepBudgetSignal } from "./resolved-client";
import type { LinearClientLike, LinearUserRef, MaybeLazy } from "./types";

export const DAY_MS = 24 * 60 * 60 * 1000;

/* ------------------------------------------------------------
 * small helpers
 * ---------------------------------------------------------- */

export function toMs(d: Date | string | undefined | null): number {
  if (d == null) return 0;
  if (d instanceof Date) return d.getTime();
  return Date.parse(d) || 0;
}

/* The configured triage team, by its KEY ("ENG") or by its name. Teams get
 * renamed, and a lookup by the old name then finds nothing: the triage lane
 * comes back empty with no error. A key changes only together with every issue
 * identifier, so a key is the better thing to configure. */
const TEAM_KEY = /^[A-Z][A-Z0-9_]{0,6}$/;

/** An issue filter's `team` clause for the configured triage team. */
export function triageTeamFilter(configured: string): Record<string, unknown> {
  const v = configured.trim();
  return TEAM_KEY.test(v)
    ? { key: { eq: v } }
    : { or: [{ key: { eq: v.toUpperCase() } }, { name: { eqIgnoreCase: v } }] };
}

/** Is this the configured triage team? Key or name, either case. */
export function isTriageTeam(t: { name?: string | null; key?: string | null }, configured: string): boolean {
  const v = configured.trim().toLowerCase();
  return !!v && ((t.key ?? "").toLowerCase() === v || (t.name ?? "").trim().toLowerCase() === v);
}

export function nameOf(u: LinearUserRef | undefined): string {
  // Linear returns the EMAIL as `name` for accounts that never set a display
  // name, so prefer whichever field reads like a person and humanize the rest.
  const first = u?.name || u?.displayName || u?.email;
  return first ? personName(first) || "?" : "?";
}

/** await both plain fixture values and the SDK's lazy relation promises */
export async function lazy<T>(v: MaybeLazy<T | undefined> | undefined): Promise<T | undefined> {
  return (await v) ?? undefined;
}

export function ownerLinearEmail(ctx: AdapterContext): string {
  return (ctx.config.owner.linearUserEmail ?? ctx.config.owner.email).toLowerCase();
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
}

export function detectLinearSelfActivity(
  event: unknown,
  ownerEmail: string,
): SelfActivity | null {
  const e = asRecord(event);
  if (!e) return null;
  const data = asRecord(e.data);
  const actor = asRecord(e.actor);
  const actorEmail =
    typeof actor?.email === "string" ? actor.email.toLowerCase() : undefined;
  const owner = ownerEmail.toLowerCase();

  if (e.type === "Comment") {
    const issueId = data?.issueId;
    if (typeof issueId === "string" && issueId && actorEmail === owner) {
      return {
        itemId: `linear:${issueId}`,
        evidence: "owner commented in Linear",
        ts: Date.now(),
      };
    }
    return null;
  }

  if (e.type === "Issue" && e.action === "update") {
    const id = data?.id;
    if (typeof id === "string" && id && actorEmail === owner) {
      return {
        itemId: `linear:${id}`,
        evidence: "owner updated in Linear",
        ts: Date.now(),
      };
    }
    return null;
  }

  // notification read natively in Linear's inbox (SDK ships
  // *NotificationWebhookPayload types; the envelope is app-user scoped,
  // so a missing actor email still means "the owner read it")
  if (e.type === "IssueNotification" && e.action === "read") {
    const issueId =
      typeof data?.issueId === "string"
        ? data.issueId
        : (asRecord(data?.issue)?.id as string | undefined);
    if (typeof issueId === "string" && issueId && (actorEmail === undefined || actorEmail === owner)) {
      return {
        itemId: `linear:${issueId}`,
        evidence: "owner read the Linear notification",
        ts: Date.now(),
      };
    }
    return null;
  }

  return null;
}

export function buildClient(ctx: AdapterContext): LinearClientLike {
  const { apiKey, accessToken } = ctx.credentials;
  if (!apiKey && !accessToken) {
    throw new Error(
      "linear adapter: credentials.apiKey or credentials.accessToken is required",
    );
  }
  // structural assignment doubles as a compile-time check that the real
  // LinearClient satisfies our minimal client interface
  const sdk = apiKey
    ? new LinearClient({ apiKey, signal: sweepBudgetSignal() })
    : new LinearClient({ accessToken, signal: sweepBudgetSignal() });
  const client: LinearClientLike = sdk;
  // notification writes by mutation name (see notificationWrites): the SDK's
  // method names drift between versions and a renamed one silently drops the write
  Object.assign(
    client,
    notificationWrites(async (q, v) => ({ data: (await sdk.client.rawRequest(q, v)).data })),
  );
  return client;
}

