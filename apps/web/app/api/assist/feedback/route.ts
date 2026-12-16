import { z } from "zod";
import { applyDecision, audit, getDb, recordReview, saveCorrection, schema } from "@mission-control/db";
import { and, eq } from "drizzle-orm";
import { withSession } from "@/lib/session";
import { loadCredentials, sourceStatus, userAdapterContext } from "@/lib/services";
import { syncReadToSource } from "@/lib/source-sync";
import { invalidBody, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const Body = z.object({
  itemId: z.string().max(300).nullable().optional(),
  kind: z.enum(["email", "linear", "backlog", "rule"]),
  title: z.string().max(300).nullable().optional(),
  /** why the assistant did it (its rule, in words; the rule id for a plan) */
  why: z.string().max(200).nullable().optional(),
  /** what the person says was wrong, typed or dictated */
  note: z.string().trim().min(1).max(1000),
});

async function restoreAtSource(userId: string, itemId: string, source: string): Promise<void> {
  if (source === "linear") return syncReadToSource(getDb(), userId, itemId, "undo");
  if (source !== "gmail") return;
  const db = getDb();
  const creds = await loadCredentials(db, userId);
  if (!sourceStatus(creds).gmail) return;
  const { markThreadUnread } = await import("@mission-control/adapter-gmail");
  await markThreadUnread(await userAdapterContext(db, userId, creds), itemId.replace(/^gmail:/, ""));
}

const DID: Record<z.infer<typeof Body>["kind"], string> = {
  email: "cleared an email",
  linear: "cleared a Linear notification",
  backlog: "moved a ticket to Backlog",
  rule: "ran a plan by itself",
};

/** The person's word on something the assistant did by itself. It is kept as
 * a correction every later brief applies, and the card comes back to their
 * list. */
export async function POST(req: Request) {
  return withSession(async (userId) => {
    const parsed = Body.safeParse(await readJson(req));
    if (!parsed.success) return invalidBody(parsed.error, "assist/feedback");
    const b = parsed.data;
    const db = getDb();
    await saveCorrection(
      db,
      userId,
      `You ${DID[b.kind]}${b.title ? ` ("${b.title}")` : ""}${b.why ? ` because: ${b.why}` : ""}. They said: ${b.note}`,
    );
    let reopened = false;
    if (b.itemId) {
      const [row] = await db
        .select({ id: schema.items.id, state: schema.items.state, source: schema.items.source })
        .from(schema.items)
        .where(and(eq(schema.items.userId, userId), eq(schema.items.id, b.itemId)))
        .limit(1);
      if (row?.state === "done") {
        await applyDecision(db, { userId, itemId: row.id, action: "undo", meta: { undoAction: "done", evidence: "they said the assistant was wrong" } });
        reopened = true;
        // undo what the assistant did at the source too, or the next sweep
        // closes the card again (a read thread, an archived notification)
        await restoreAtSource(userId, row.id, row.source).catch((e: unknown) =>
          console.warn("[assist/feedback] could not restore at the source:", e instanceof Error ? e.message : e),
        );
      }
      if (b.kind === "rule" && b.why && row) {
        await recordReview(db, { userId, itemId: row.id, source: row.source, rule: b.why, proposed: {}, verdict: "reject", reason: b.note.slice(0, 300) });
      }
    }
    await audit(db, userId, "assistant.correction", { itemId: b.itemId ?? null, kind: b.kind, why: b.why ?? null }).catch(() => {});
    return Response.json({ ok: true, reopened });
  });
}
