import { rowToCanonical } from "@mission-control/db";
import { labelKey, linearMeta } from "@mission-control/core";
import type { RoutingWorkload } from "@mission-control/enrichment";
import { z } from "zod";
import { requireAiGateway } from "@/lib/ai";
import { cachedFetch } from "@/lib/cache";
import { cachedTriageOptions, OPTIONS_TTL_MS } from "@/lib/linear-options";
import { teamProjectsKey, workloadKey } from "@/lib/settings-keys";
import { getTeamDirectory } from "@/lib/roster";
import { adapterContext, loadOwnedItem, requireConnectedSource, resolveUserConfig } from "@/lib/services";
import { withSession } from "@/lib/session";
import { invalidBody, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BodySchema = z.object({ itemId: z.string() });

/** who-works-on-what changes slowly; a snapshot every few hours is enough
 * evidence for routing and keeps the per-card cost at one LLM call */
const WORKLOAD_TTL_MS = 6 * 3_600_000;

/**
 * Propose how to route a triage card — who, stage, priority, deadline,
 * project, team — grounded in the team's live Linear workload and the
 * active project briefs. Every field comes back WITH its Linear id already
 * resolved, so the client applies the whole proposal with one tap through
 * /api/linear/update. Read-only itself; nothing routes until that tap.
 */
export async function POST(req: Request) {
  return withSession(async (userId) => {
    const parsed = BodySchema.safeParse(await readJson(req));
    if (!parsed.success) {
      return invalidBody(parsed.error, "linear/route-suggest");
    }
    const { db, creds } = await requireConnectedSource(userId, "linear", "Linear not connected");
    const row = await loadOwnedItem(db, userId, parsed.data.itemId, "linear");
    const item = rowToCanonical(row);

    const cfg = await resolveUserConfig(db, userId);
    const ctx = adapterContext(creds, cfg);
    const { fetchTeamWorkload, fetchTeamProjectIds } = await import("@mission-control/adapter-linear");

    // workload snapshot + routing options, both TTL-cached side by side
    const [workload, options] = await Promise.all([
      cachedFetch<RoutingWorkload[]>(
        db,
        workloadKey(userId),
        WORKLOAD_TTL_MS,
        () => fetchTeamWorkload(ctx),
        (w) => w.length === 0,
      ).then((w) => w ?? []),
      cachedTriageOptions(db, userId, ctx),
    ]);
    if (!options) {
      return Response.json({ suggestion: null });
    }

    const directory = await getTeamDirectory(db, userId, creds);
    const { gateway } = await requireAiGateway(db, userId);
    const { suggestRouting } = await import("@mission-control/enrichment");
    const currentTeam = (linearMeta(item).team ?? "") ||
      cfg.linear.triageTeam;

    /* Only projects THIS issue's team may file under. A Linear project belongs
     * to one or more teams, and Linear rejects the whole update when an issue
     * is filed under a project its team cannot see ("Discrepancy between issue
     * team and state, cycle or project"). The write path drops such a project
     * as a backstop; filtering here means the card never promises one it will
     * not carry. An empty set means the lookup could not answer, and then
     * every project stays on offer. */
    const teamId =
      options.teams.find((t) => labelKey(t.name) === labelKey(currentTeam))?.id ??
      options.triageTeamId;
    const allowedProjects = teamId
      ? await cachedFetch<string[]>(
          db,
          teamProjectsKey(userId, teamId),
          OPTIONS_TTL_MS,
          async () => [...(await fetchTeamProjectIds(ctx, teamId))],
          (ids) => ids.length === 0,
        ).then((ids) => new Set(ids ?? []))
      : new Set<string>();
    const offeredProjects = allowedProjects.size
      ? options.projects.filter((p) => allowedProjects.has(p.id))
      : options.projects;

    const s = await suggestRouting(cfg, gateway, item, directory, workload, {
      projects: offeredProjects.map((p) => ({ name: p.name, ...(p.description ? { description: p.description } : {}) })),
      teams: options.teams.map((t) => t.name),
      currentTeam,
    });
    if (!s) return Response.json({ suggestion: null });

    // resolve every proposed field to its Linear id — the tap must be one write
    const norm = labelKey;
    const assigneeId = directory.find((m) => m.email === s.assigneeEmail)?.id ?? null;
    const state = options.states.find((st) => norm(st.name) === norm(s.status)) ?? null;
    const priority = options.priorities.find((p) => norm(p.label) === norm(s.priority)) ?? null;
    const project = s.project
      ? (offeredProjects.find((p) => norm(p.name) === norm(s.project ?? "")) ?? null)
      : null;
    const team = s.team
      ? (options.teams.find((t) => norm(t.name) === norm(s.team ?? "")) ?? null)
      : null;
    if (!assigneeId) return Response.json({ suggestion: null });

    return Response.json({
      suggestion: {
        ...s,
        assigneeId,
        stateId: state?.id ?? null,
        stateName: state?.name ?? s.status,
        stateType: state?.type ?? null,
        priorityValue: priority?.value ?? 3,
        projectId: project?.id ?? null,
        projectName: project?.name ?? null,
        teamId: team?.id ?? null,
        teamName: team?.name ?? null,
        currentTeam,
      },
    });
  });
}
