import {
  issueDrifted,
  learnFromSelf,
  observedLesson,
  proposalInputFor,
  proposeFor,
  type IssueNow,
  type Proposal,
  type ProposalAction,
  type Verdict,
} from "@mission-control/core";
import { getInstanceConfig } from "@mission-control/config";
import { applyDecision, audit, getDb, recordReview, rowToCanonical, schema } from "@mission-control/db";
import { and, eq, gte } from "drizzle-orm";
import { cachedTriageOptions } from "./linear-options";
import { loadCredentials, userAdapterContext } from "./services";
import { syncReadToSource } from "./source-sync";

/* ============================================================
 * The assistant's hands: the proposal for a stored card, and the one
 * executor that carries it out on the owner's D (and Do all).
 * ============================================================ */

type Db = ReturnType<typeof getDb>;
type ItemRow = typeof schema.items.$inferSelect;

export function proposalForRow(row: ItemRow): Proposal {
  return proposeFor(proposalInputFor(rowToCanonical(row), row.digest, getInstanceConfig().routing));
}

/** What the card looked like when it was decided — the features a later
 * learner reads next to the verdict. */
export function reviewFeatures(row: ItemRow): Record<string, unknown> {
  const m = (row.sourceMeta ?? {}) as Record<string, unknown>;
  return {
    kind: row.kind,
    u: row.digest?.u ?? null,
    type: row.digest?.type ?? null,
    hasAsk: !!row.digest?.ask,
    ...(row.source === "linear"
      ? { priority: m.priority ?? null, project: m.project ?? null, labels: m.labels ?? null, parent: m.parent ?? null, creator: m.creator ?? null }
      : {}),
    ...(row.source === "slack" ? { channel: m.channel ?? null } : {}),
    from: row.fromName,
  };
}

/** A name reduced to its letters, any alphabet: "Łukasz N." and "łukaszn". */
function norm(s: string): string {
  return s.toLowerCase().replace(/@.*$/, "").replace(/[^\p{L}]/gu, "");
}

/** "Jordan Keller" and "jordan.keller@acme.example" → ["jordan", "keller"] */
function nameParts(s: string): string[] {
  return s.toLowerCase().replace(/@.*$/, "").split(/[^\p{L}]+/u).filter(Boolean);
}

/** The member a rule or a ticket means: the same name, or one that starts
 * with it ("Jordan" for "Jordan Keller"). An empty name matches nobody. */
export function memberFor<T extends { name: string }>(members: readonly T[], wanted: string): T | undefined {
  const want = norm(wanted);
  if (!want) return undefined;
  const parts = nameParts(wanted);
  return (
    members.find((m) => norm(m.name) === want) ??
    members.find((m) => {
      const have = nameParts(m.name);
      const n = Math.min(have.length, parts.length);
      // whole words only: "Max" is not "Maxine"
      return n > 0 && have.slice(0, n).join(" ") === parts.slice(0, n).join(" ");
    })
  );
}

/** A stage by its usual name, else the first one of that kind: teams rename
 * "Todo" to "Ready" and "Backlog" to "Icebox". */
export function stageFor<T extends { name: string; type?: string }>(
  states: readonly T[],
  wanted: "Todo" | "Backlog",
): T | undefined {
  const type = wanted === "Backlog" ? "backlog" : "unstarted";
  return (
    states.find((s) => s.name.trim().toLowerCase() === wanted.toLowerCase()) ?? states.find((s) => s.type === type)
  );
}

export type ExecResult = { ok: true; did: string } | { ok: false; error: string };

/** Carry out a proposal. Replies and decisions are never executed here —
 * they are the owner's, in the card's own composer and panels. */
export async function executeProposal(db: Db, userId: string, row: ItemRow, p: Proposal): Promise<ExecResult> {
  const a = p.action;
  if (a.kind === "reply" || a.kind === "decide") return { ok: false, error: "that one is yours to do" };

  if (a.kind === "clear") {
    await applyDecision(db, { userId, itemId: row.id, action: "done", meta: { evidence: `assistant: ${p.rule}` } });
    await syncReadToSource(db, userId, row.id, "done").catch(() => {});
    return { ok: true, did: "cleared" };
  }

  // the rest are Linear writes on the issue behind the card
  if (row.source !== "linear" || !row.id.startsWith("linear:") || row.id.startsWith("linear:notif:")) {
    return { ok: false, error: "not a Linear issue" };
  }
  const creds = await loadCredentials(db, userId);
  const ctx = await userAdapterContext(db, userId, creds);
  const { updateIssueFields, cancelIssue } = await import("@mission-control/adapter-linear");
  const issueId = row.id.replace(/^linear:/, "");

  if (a.kind === "cancel") {
    const r = await cancelIssue(ctx, issueId, a.comment);
    if (!r.ok) return { ok: false, error: r.error ?? "cancel failed" };
    await applyDecision(db, { userId, itemId: row.id, action: "done", meta: { evidence: `assistant: canceled (${p.rule})` } });
    return { ok: true, did: "canceled" };
  }

  const options = await cachedTriageOptions(db, userId, ctx);
  if (!options) return { ok: false, error: "Linear options unavailable" };
  // without the triage team there are no stages or people to route to; say
  // which team, not "no Todo state" or "no member matches"
  if (!options.triageTeamId) {
    return {
      ok: false,
      error: ctx.config.linear.triageTeam
        ? `Linear has no team "${ctx.config.linear.triageTeam}" to route in`
        : "No triage team is set (LINEAR_TRIAGE_TEAM)",
    };
  }
  const wantState = a.kind === "backlog" ? "Backlog" : a.state;
  const state = wantState ? stageFor(options.states, wantState) : undefined;
  if (wantState && !state) return { ok: false, error: `no "${wantState}" state` };
  let assigneeId: string | undefined;
  if (a.kind === "route" && a.assignee) {
    const hit = memberFor(options.members, a.assignee);
    if (!hit) return { ok: false, error: `no Linear member matches "${a.assignee}"` };
    assigneeId = hit.id;
  }
  const res = await updateIssueFields(ctx, issueId, {
    ...(state ? { stateId: state.id } : {}),
    ...(assigneeId ? { assigneeId } : {}),
    ...(a.kind === "route" && a.priority !== undefined ? { priority: a.priority } : {}),
  });
  if (!res.ok) return { ok: false, error: res.error ?? "update failed" };
  // routed: the card has done its job here (the sweep would resolve it anyway
  // once the ticket leaves Triage — this makes it immediate)
  await applyDecision(db, { userId, itemId: row.id, action: "external", meta: { evidence: `assistant: ${p.title}` } });
  await audit(db, userId, "assistant.linear_routed", { itemId: row.id, rule: p.rule, action: a }).catch(() => {});
  return { ok: true, did: a.kind === "backlog" ? "moved to Backlog" : `routed${a.assignee ? " to " + a.assignee : ""}` };
}

export async function loadRow(db: Db, userId: string, itemId: string): Promise<ItemRow | null> {
  const rows = await db
    .select()
    .from(schema.items)
    .where(and(eq(schema.items.userId, userId), eq(schema.items.id, itemId)))
    .limit(1);
  return rows[0] ?? null;
}

/** The Linear issue behind a card, as it stands now; undefined when it
 * cannot be read (the caller then learns nothing rather than guessing). */
async function readIssueNow(db: Db, userId: string, row: ItemRow): Promise<IssueNow | undefined> {
  const creds = await loadCredentials(db, userId);
  const ctx = await userAdapterContext(db, userId, creds);
  const { createLinearRaw, fetchIssueNow } = await import("@mission-control/adapter-linear");
  return fetchIssueNow(createLinearRaw(ctx), row.id.replace(/^linear:/, "")).catch((e: unknown) => {
    // the plan then runs (or the card closes) as before; the log says why no lesson was taken
    console.warn("[assist] reading the Linear issue failed:", e instanceof Error ? e.message : e);
    return undefined;
  });
}

const isLinearIssue = (row: ItemRow) =>
  row.source === "linear" && row.id.startsWith("linear:") && !row.id.startsWith("linear:notif:");

/** One review: record it, and on accept carry the proposal out.
 *
 * Two outcomes never write to the source:
 * - `self`: the owner handled it in the source (opened it from the card and
 *   came back with D). The card closes; the lesson is read off the ticket as
 *   they left it (learnFromSelf), not asked for.
 * - a Linear plan whose ticket changed since the card saw it: someone (most
 *   often the owner) already did it there, so writing the plan would undo that. */
export async function reviewProposal(
  db: Db,
  userId: string,
  input: {
    itemId: string;
    verdict: Verdict;
    reason?: string | null;
    final?: Record<string, unknown> | null;
    dwellMs?: number | null;
    self?: boolean;
    /** the plan the card showed; the server's own when absent */
    shown?: { rule: string; action: ProposalAction; title?: string } | null;
  },
): Promise<{ proposal: Proposal; exec?: ExecResult } | { error: string; status: number }> {
  const row = await loadRow(db, userId, input.itemId);
  if (!row) return { error: "card not found", status: 404 };
  const proposal = proposalForRow(row);
  const plan = input.shown?.action ?? proposal.action;
  const rule = input.shown?.rule ?? proposal.rule;
  const record = (verdict: Verdict, reason: string | null, final: Record<string, unknown> | null) =>
    recordReview(db, {
      userId,
      itemId: row.id,
      source: row.source,
      rule,
      proposed: { ...plan, title: input.shown?.title ?? proposal.title } as Record<string, unknown>,
      verdict,
      reason,
      final,
      features: reviewFeatures(row),
      dwellMs: input.dwellMs ?? null,
    });

  const writesLinear = isLinearIssue(row) && (plan.kind === "route" || plan.kind === "backlog" || plan.kind === "cancel");
  if (input.self || (input.verdict === "accept" && proposal.bucket === "approve" && writesLinear)) {
    const now = isLinearIssue(row) ? await readIssueNow(db, userId, row) : undefined;
    const drifted = !input.self && !!now && issueDrifted(row.sourceMeta ?? {}, now);
    if (input.self || drifted) {
      await applyDecision(db, {
        userId,
        itemId: row.id,
        action: "done",
        meta: { evidence: drifted ? "changed in Linear before the plan ran" : "handled by you in the source" },
      });
      await syncReadToSource(db, userId, row.id, "done").catch(() => {});
      // an issue we could not read teaches nothing: no guessed verdict
      if (isLinearIssue(row) && !now) return { proposal, exec: { ok: true, did: "closed" } };
      const o = learnFromSelf(plan, now);
      await record(o.verdict, drifted ? "Changed in Linear" : o.reason, o.final ?? null);
      return { proposal, exec: { ok: true, did: drifted ? "already changed in Linear: closed here, nothing overwritten" : o.summary } };
    }
  }

  let exec: ExecResult | undefined;
  if (input.verdict === "accept" && proposal.bucket === "approve") {
    exec = await executeProposal(db, userId, row, proposal);
    // a failed execution is not agreement: nothing happened
    if (!exec.ok) return { proposal, exec };
  }
  await record(input.verdict, input.reason ?? null, input.final ?? null);
  return { proposal, exec };
}

/* ---------- lessons from cards the sync closed ----------
 * Many cards are handled in the source and never opened here again: the sweep
 * sees the owner's own activity there and closes the card. That is the most
 * honest answer the assistant gets, so it is recorded like a review. Which
 * lesson each close teaches is observedLesson (core, tested). */

export async function learnFromExternalCloses(db: Db, userId: string, since: Date): Promise<number> {
  const closes = await db
    .select({ itemId: schema.decisions.itemId, meta: schema.decisions.meta })
    .from(schema.decisions)
    .where(and(eq(schema.decisions.userId, userId), eq(schema.decisions.action, "external"), gte(schema.decisions.createdAt, since)));
  let learned = 0;
  for (const c of closes) {
    const evidence = typeof c.meta?.evidence === "string" ? c.meta.evidence : "";
    if (/^(auto:|assistant:|moved to )/.test(evidence)) continue;
    const row = await loadRow(db, userId, c.itemId);
    if (!row) continue;
    const msgs = [...(row.body.thread ?? []), ...(row.body.transcript ?? [])] as { ts?: number; me?: boolean }[];
    const newest = msgs.reduce<{ ts?: number; me?: boolean } | null>((a, m) => (!a || (m.ts ?? 0) >= (a.ts ?? 0) ? m : a), null);
    const lastMine = !!newest?.me;
    if (!/^owner /.test(evidence) && !lastMine) continue;
    // what the owner did, in words: the source's own evidence, or a reply on the card
    const seen = /^owner /.test(evidence) ? evidence : "replied";
    // one lesson per close: a D on this card in the same window already said it
    const [already] = await db
      .select({ id: schema.proposalReviews.id })
      .from(schema.proposalReviews)
      .where(and(eq(schema.proposalReviews.userId, userId.toLowerCase()), eq(schema.proposalReviews.itemId, row.id), gte(schema.proposalReviews.createdAt, since)))
      .limit(1);
    if (already) continue;
    const plan = proposalForRow(row);
    const kind = observedLesson(evidence, plan, isLinearIssue(row), lastMine);
    let lesson: { verdict: Verdict; reason: string; final?: Record<string, unknown> } | null = null;
    if (kind === "accept") {
      lesson = { verdict: "accept", reason: `Observed: ${seen}` };
    } else if (kind === "read-ticket") {
      const now = await readIssueNow(db, userId, row);
      if (now) {
        const o = learnFromSelf(plan.action, now);
        lesson = { verdict: o.verdict, reason: `Observed: ${seen}`, ...(o.final ? { final: o.final } : {}) };
      }
    } else if (kind === "needs-me") {
      lesson = { verdict: "reject", reason: "Needs me", final: { observed: seen } };
    }
    if (!lesson) continue;
    await recordReview(db, {
      userId,
      itemId: row.id,
      source: row.source,
      rule: plan.rule,
      proposed: { ...plan.action, title: plan.title } as Record<string, unknown>,
      verdict: lesson.verdict,
      reason: lesson.reason,
      final: lesson.final ?? null,
      features: { ...reviewFeatures(row), observed: evidence, ...(lastMine ? { lastMine: true } : {}) },
    });
    learned++;
  }
  return learned;
}
