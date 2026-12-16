import { triageGroomEnabled } from "@mission-control/core";
import { applyDecision, audit, getDb, schema } from "@mission-control/db";
import { and, eq } from "drizzle-orm";
import { loadCredentials, resolveUserContext, userAdapterContext } from "./services";

/* ============================================================
 * Triage grooming for one person: the sync pass runs it on every sweep
 * when their switch is on (Tuning → Inbox auto-clear).
 * Each move is audited as `linear.triage_groomed` with its reason, and the
 * card of a moved ticket is resolved here at once instead of waiting for the
 * next sweep to notice the ticket left Triage.
 * ============================================================ */

type Db = ReturnType<typeof getDb>;

export interface GroomRun {
  moved: { id: string; identifier: string; title: string; url: string; reason: string }[];
  kept: number;
  skipped: { identifier: string; why: string }[];
  backlogState: string | null;
}

export async function runTriageGroom(db: Db, userId: string): Promise<GroomRun | { off: true } | { error: string }> {
  const { cfg, profile } = await resolveUserContext(db, userId);
  if (!triageGroomEnabled(profile?.prefs)) return { off: true };
  if (!cfg.linear.triageTeam) return { off: true };
  const creds = await loadCredentials(db, userId);
  if (!creds.linear.apiKey && !creds.linear.accessToken) return { error: "Linear not connected" };
  const { createLinearRaw, groomTriage } = await import("@mission-control/adapter-linear");
  const ctx = await userAdapterContext(db, userId, creds);
  // every ticket grooming moved before: one back in Triage was put there by a person
  const past = await db
    .select({ detail: schema.auditLog.detail })
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.userId, userId), eq(schema.auditLog.what, "linear.triage_groomed")));
  const movedBefore = new Set(past.map((r) => r.detail?.issueId).filter((x): x is string => typeof x === "string"));
  let res;
  try {
    res = await groomTriage(createLinearRaw(ctx), {
      team: cfg.linear.triageTeam,
      triageStatus: cfg.linear.triageStatus,
      movedBefore,
      keepLabels: cfg.linear.keepInTriageLabels,
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  for (const m of res.moved) {
    await audit(db, userId, "linear.triage_groomed", {
      source: "linear",
      issue: m.identifier,
      issueId: m.id,
      reason: m.reason,
      to: res.backlogState,
    }).catch(() => {});
    const itemId = `linear:${m.id}`;
    const open = await db
      .select({ id: schema.items.id })
      .from(schema.items)
      .where(and(eq(schema.items.userId, userId), eq(schema.items.id, itemId), eq(schema.items.state, "open")))
      .limit(1);
    if (open.length) {
      await applyDecision(db, {
        userId,
        itemId,
        action: "external",
        meta: { evidence: `moved to ${res.backlogState ?? "Backlog"}: ${m.reason}` },
      }).catch(() => {});
    }
  }
  return {
    moved: res.moved,
    kept: res.kept.length,
    skipped: res.skipped,
    backlogState: res.backlogState,
  };
}
