/* ============================================================
 * Triage grooming: tickets that are not ready to be routed leave Triage
 * for the team's Backlog on their own, so Triage holds only what needs a
 * routing decision now.
 *
 * When someone files a whole plan as a batch of unprioritised tickets,
 * Triage turns into noise. A ticket that is plainly
 * a subtask, or plainly not ready (nobody has set a priority), belongs in the
 * backlog. Two deterministic signals say exactly that, and nothing looser:
 *
 *   subtask      it has a parent. The parent is what gets routed; its
 *                children follow it and only clutter Triage.
 *   no priority  nobody has said how much it matters yet, so it cannot be
 *                routed: it is still being shaped.
 *
 * Guards, because moving someone's ticket is a write in a shared tool:
 *   - a ticket younger than GRACE_MS is left alone: its author may still
 *     be filling in the priority or the parent
 *   - a due date within DUE_GUARD_MS keeps it in Triage whatever it lacks
 *   - a ticket with one of the config's `linear.keepInTriageLabels` stays:
 *     some automations file tickets with no priority on purpose, for a
 *     person to route by hand
 *   - a ticket grooming already moved once is never moved again: back in
 *     Triage, a person put it there, and that is their call
 *   - right before each move the ticket is read again, and it moves only if
 *     it is STILL in this team's triage state (a ticket that moved to
 *     another team meanwhile is that team's call)
 *
 * Pure verdicts + one raw query + one mutation per move; every move is
 * returned so the caller audits it.
 * ============================================================ */

import { triageTeamFilter } from "./client";
import type { RawRequest } from "./resolved-client";

export const GROOM_GRACE_MS = 15 * 60_000;
export const GROOM_DUE_GUARD_MS = 7 * 24 * 3600_000;

export interface GroomIssue {
  id: string;
  identifier: string;
  title: string;
  url: string;
  /** Linear's 0..4, 0 = no priority */
  priority: number | null;
  createdAt: string;
  dueDate: string | null;
  parentIdentifier: string | null;
  labels?: string[];
}

export type GroomVerdict = { move: true; reason: string } | { move: false; why: string };

export interface GroomRules {
  /** grooming moved this ticket once before */
  movedBefore?: boolean;
  /** labels whose tickets wait in Triage for a person, any letter case */
  keepLabels?: readonly string[];
}

export function groomVerdict(issue: GroomIssue, now: number, opts: GroomRules = {}): GroomVerdict {
  if (now - Date.parse(issue.createdAt) < GROOM_GRACE_MS) {
    return { move: false, why: "just filed" };
  }
  if (opts.movedBefore) {
    return { move: false, why: "moved once already; a person put it back" };
  }
  if (issue.dueDate && Date.parse(issue.dueDate) - now < GROOM_DUE_GUARD_MS) {
    return { move: false, why: "due within a week" };
  }
  const keep = (opts.keepLabels ?? []).map((l) => l.toLowerCase());
  const kept = (issue.labels ?? []).find((l) => keep.includes(l.trim().toLowerCase()));
  if (kept) {
    return { move: false, why: `labelled ${kept}: waits for a person` };
  }
  if (issue.parentIdentifier) {
    return { move: true, reason: `subtask of ${issue.parentIdentifier}` };
  }
  if (!issue.priority) {
    return { move: true, reason: "no priority set yet" };
  }
  return { move: false, why: "ready to route" };
}

export interface GroomMove {
  id: string;
  identifier: string;
  title: string;
  url: string;
  reason: string;
}

export interface GroomResult {
  moved: GroomMove[];
  /** tickets that stay in Triage, with why: the report says what it left */
  kept: { identifier: string; why: string }[];
  /** moves that failed or were skipped at the last check */
  skipped: { identifier: string; why: string }[];
  backlogState: string | null;
}

const TRIAGE_QUERY = `
query GroomTriage($team: TeamFilter!, $triage: String!) {
  issues(first: 100, includeArchived: false, filter: {
    team: $team, state: { name: { eq: $triage } }
  }) {
    nodes {
      id identifier title url priority createdAt dueDate
      parent { identifier }
      labels(first: 20) { nodes { name } }
      team { id states(first: 50) { nodes { id name type } } }
    }
  }
}`;

const RECHECK_QUERY = `
query GroomRecheck($id: String!) {
  issue(id: $id) { id team { id } state { name type } }
}`;

const MOVE_MUTATION = `
mutation GroomMove($id: String!, $stateId: String!) {
  issueUpdate(id: $id, input: { stateId: $stateId }) { success }
}`;

interface RawTriageNode {
  id: string;
  identifier: string;
  title: string;
  url: string;
  priority?: number | null;
  createdAt: string;
  dueDate?: string | null;
  parent?: { identifier?: string } | null;
  labels?: { nodes?: { name?: string }[] } | null;
  team?: { id: string; states?: { nodes: { id: string; name: string; type: string }[] } } | null;
}

/** The team's Backlog: the state named "Backlog" if there is one, else the
 * first state of type backlog (a team may have an "Icebox" too, and the named
 * one wins so a ticket never lands in the freezer by accident). */
export function pickBacklogState(
  states: { id: string; name: string; type: string }[],
): { id: string; name: string } | null {
  const backlog = states.filter((s) => s.type === "backlog");
  return backlog.find((s) => s.name.trim().toLowerCase() === "backlog") ?? backlog[0] ?? null;
}

export async function groomTriage(
  request: RawRequest,
  opts: {
    team: string;
    triageStatus: string;
    now?: number;
    dryRun?: boolean;
    /** ids of issues grooming moved before (the caller's audit trail) */
    movedBefore?: ReadonlySet<string>;
    keepLabels?: readonly string[];
  },
): Promise<GroomResult> {
  const now = opts.now ?? Date.now();
  const res = (await request(TRIAGE_QUERY, { team: triageTeamFilter(opts.team), triage: opts.triageStatus })) as {
    data?: { issues?: { nodes?: RawTriageNode[] } };
  };
  const nodes = res.data?.issues?.nodes ?? [];
  const out: GroomResult = { moved: [], kept: [], skipped: [], backlogState: null };
  for (const n of nodes) {
    const issue: GroomIssue = {
      id: n.id,
      identifier: n.identifier,
      title: n.title,
      url: n.url,
      priority: n.priority ?? null,
      createdAt: n.createdAt,
      dueDate: n.dueDate ?? null,
      parentIdentifier: n.parent?.identifier ?? null,
      labels: (n.labels?.nodes ?? []).map((l) => l.name ?? "").filter(Boolean),
    };
    const verdict = groomVerdict(issue, now, { movedBefore: opts.movedBefore?.has(n.id), keepLabels: opts.keepLabels });
    if (!verdict.move) {
      out.kept.push({ identifier: n.identifier, why: verdict.why });
      continue;
    }
    const backlog = pickBacklogState(n.team?.states?.nodes ?? []);
    if (!backlog || !n.team) {
      out.skipped.push({ identifier: n.identifier, why: "team has no Backlog state" });
      continue;
    }
    out.backlogState = backlog.name;
    if (opts.dryRun) {
      out.moved.push({ id: n.id, identifier: n.identifier, title: n.title, url: n.url, reason: verdict.reason });
      continue;
    }
    try {
      const again = (await request(RECHECK_QUERY, { id: n.id })) as {
        data?: { issue?: { team?: { id?: string }; state?: { name?: string; type?: string } } };
      };
      const cur = again.data?.issue;
      if (cur?.team?.id !== n.team.id || cur?.state?.name !== opts.triageStatus) {
        out.skipped.push({ identifier: n.identifier, why: "left Triage meanwhile" });
        continue;
      }
      const moved = (await request(MOVE_MUTATION, { id: n.id, stateId: backlog.id })) as {
        data?: { issueUpdate?: { success?: boolean } };
      };
      if (!moved.data?.issueUpdate?.success) {
        out.skipped.push({ identifier: n.identifier, why: "Linear refused the move" });
        continue;
      }
      out.moved.push({ id: n.id, identifier: n.identifier, title: n.title, url: n.url, reason: verdict.reason });
    } catch (e) {
      out.skipped.push({ identifier: n.identifier, why: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}
