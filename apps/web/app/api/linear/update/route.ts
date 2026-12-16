import { audit, publishEvent, rowToCanonical, schema } from "@mission-control/db";
import { contentHash } from "@mission-control/core";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { loadOwnedItem, requireConnectedSource, userAdapterContext } from "@/lib/services";
import { withSession } from "@/lib/session";
import { invalidBody, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const BodySchema = z.object({
  itemId: z.string(),
  assigneeId: z.string().nullable().optional(),
  assigneeName: z.string().optional(), // for optimistic local display
  dueDate: z.string().nullable().optional(),
  priority: z.number().int().min(0).max(4).optional(),
  stateId: z.string().optional(),
  stateName: z.string().optional(),
  stateType: z.string().optional(),
  /** a stage the owner named rather than picked: resolved in the issue's own
   * team, after any move (see updateIssueFields) */
  stateRequest: z.string().min(1).max(80).optional(),
  teamId: z.string().optional(),
  teamName: z.string().optional(),
  cycleId: z.string().nullable().optional(),
  cycleName: z.string().optional(),
  projectId: z.string().nullable().optional(),
  projectName: z.string().optional(), // for optimistic local display
  /** the issue's own text, rewritten. Linear REPLACES these, so both must be
   * the complete new value; the caller approved the exact text. */
  title: z.string().min(1).max(500).optional(),
  description: z.string().max(60_000).optional(),
});

/** Two-way triage write-back to Linear.
 * Sets assignee / due / priority / stage on the issue, audit-logged, then
 * optimistically patches the local item so the card reflects it at once. */
export async function POST(req: Request) {
  return withSession(async (userId) => {
    const parsed = BodySchema.safeParse(await readJson(req));
    if (!parsed.success) {
      return invalidBody(parsed.error, "linear/update");
    }
    const body = parsed.data;
    const { db, creds } = await requireConnectedSource(userId, "linear", "Linear not connected");
    const row = await loadOwnedItem(db, userId, body.itemId, "linear");
    const issueId = body.itemId.replace(/^linear:/, "");

    const { updateIssueFields } = await import("@mission-control/adapter-linear");

    /* ONE table drives both writes a field needs: the Linear patch (ids) and
     * the optimistic sourceMeta (display names), so a new field is one line
     * and the two halves cannot drift apart. */
    const FIELDS: [keyof typeof body, string | null, string | null][] = [
      // [body key, patch key (Linear write), meta key (optimistic display)]
      ["assigneeId", "assigneeId", null],
      ["assigneeName", null, "assignee"],
      ["dueDate", "dueDate", "dueDate"],
      ["priority", "priority", "priority"],
      ["stateId", "stateId", null],
      ["stateName", null, "status"],
      ["stateType", null, "statusType"],
      ["stateRequest", "stateRequest", null],
      ["teamId", "teamId", null],
      ["teamName", null, "team"],
      ["cycleId", "cycleId", null],
      ["cycleName", null, "cycle"],
      ["projectId", "projectId", null],
      ["projectName", null, "project"],
      ["title", "title", null],
      ["description", "description", null],
    ];
    const item = rowToCanonical(row);
    const patch: Record<string, unknown> = {};
    const meta = { ...(item.sourceMeta as Record<string, unknown>) };
    for (const [bodyKey, patchKey, metaKey] of FIELDS) {
      const v = body[bodyKey];
      if (v === undefined) continue;
      if (patchKey) patch[patchKey] = v;
      if (metaKey) meta[metaKey] = v;
    }

    const result = await updateIssueFields(await userAdapterContext(db, userId, creds), issueId, patch);
    if (!result.ok) {
      return Response.json({ error: result.error ?? "update failed" }, { status: 422 });
    }
    // a named stage is only known once Linear's team has answered
    if (result.state) {
      meta.status = result.state.name;
      if (result.state.type) meta.statusType = result.state.type;
    }

    /* A rewrite changes what the ticket SAYS, so the card must carry the new
     * words and earn a fresh brief — the old one summarizes text that no
     * longer exists. Writing a new contentHash is what makes the enrichment
     * pass pick it up (digestHash then no longer matches). */
    const rewrote = body.title !== undefined || body.description !== undefined;
    const title = body.title ?? item.title;
    const full = body.description ?? item.body.full;
    const snippet = item.body.snippet ?? "";
    await db
      .update(schema.items)
      .set({
        sourceMeta: meta,
        updatedAt: new Date(),
        ...(rewrote
          ? {
              title,
              body: { ...item.body, ...(full !== undefined ? { full } : {}) },
              contentHash: contentHash(title + snippet + String(item.ts) + "|edited"),
            }
          : {}),
      })
      .where(and(eq(schema.items.userId, userId), eq(schema.items.id, body.itemId)));

    await Promise.all([
      audit(db, userId, "linear.triage_update", { itemId: body.itemId, patch, ref: result.identifier }),
      publishEvent(db, "action.executed", {
        actionId: `linear-update:${issueId}`,
        result: { ok: true, patch },
        externalRef: result.identifier,
      }),
    ]);

    return Response.json({
      ok: true,
      identifier: result.identifier,
      // a field the target team cannot hold (a project from another team) is
      // left out rather than failing the route; the card says so
      ...(result.dropped?.length ? { dropped: result.dropped } : {}),
      ...(result.state ? { state: result.state } : {}),
    });
  });
}
