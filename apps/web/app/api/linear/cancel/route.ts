import { audit, publishEvent, rowToCanonical, schema } from "@mission-control/db";
import { linearMeta } from "@mission-control/core";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { loadOwnedItem, requireConnectedSource, userAdapterContext } from "@/lib/services";
import { withSession } from "@/lib/session";
import { invalidBody, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const BodySchema = z.object({
  itemId: z.string(),
  reason: z.string().min(1),
});

/** Cancel a triage ticket with a reason (explicit owner action, approved in
 * the app). Posts the reason as a comment and moves the issue to Canceled. */
export async function POST(req: Request) {
  return withSession(async (userId) => {
    const parsed = BodySchema.safeParse(await readJson(req));
    if (!parsed.success) {
      return invalidBody(parsed.error, "linear/cancel");
    }
    const { db, creds } = await requireConnectedSource(userId, "linear", "Linear not connected");
    const row = await loadOwnedItem(db, userId, parsed.data.itemId, "linear");
    const issueId = parsed.data.itemId.replace(/^linear:/, "");

    // @Name tags in the reason become real Linear mentions (profile URLs)
    const { resolveTagMentions } = await import("@mission-control/core");
    const { getTeamDirectory } = await import("@/lib/roster");
    const reason = resolveTagMentions(
      parsed.data.reason,
      await getTeamDirectory(db, userId, creds),
    ).body;

    const { cancelIssue } = await import("@mission-control/adapter-linear");
    const result = await cancelIssue(await userAdapterContext(db, userId, creds), issueId, reason);
    if (!result.ok) {
      return Response.json({ error: result.error ?? "cancel failed" }, { status: 422 });
    }

    // optimistic local patch: reflect the cancellation + mark it done (FYI)
    const item = rowToCanonical(row);
    const meta = { ...linearMeta(item), status: "Canceled", statusType: "canceled" };
    await db
      .update(schema.items)
      .set({ sourceMeta: meta, state: "done", doneAt: new Date(), updatedAt: new Date() })
      .where(and(eq(schema.items.userId, userId), eq(schema.items.id, parsed.data.itemId)));

    await Promise.all([
      audit(db, userId, "linear.cancel", { itemId: parsed.data.itemId, reasonChars: parsed.data.reason.length }),
      publishEvent(db, "action.executed", {
        actionId: `linear-cancel:${issueId}`,
        result: { ok: true },
      }),
    ]);
    return Response.json({ ok: true });
  });
}
