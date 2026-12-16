import { z } from "zod";
import { getDb } from "@mission-control/db";
import { withSession } from "@/lib/session";
import { invalidBody, readJson } from "@/lib/http";
import { reviewProposal } from "@/lib/assist";
import type { ProposalAction } from "@mission-control/core";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const BodySchema = z.object({
  itemId: z.string().min(1),
  verdict: z.enum(["accept", "edit", "reject"]),
  /** why not: "Wrong owner", "Wrong priority", "Needs me", "Not now", free text */
  reason: z.string().max(300).nullable().optional(),
  /** what the person chose instead, when they edited */
  final: z.record(z.string(), z.unknown()).nullable().optional(),
  dwellMs: z.number().int().min(0).max(86_400_000).nullable().optional(),
  /** handled in the source by the person: close it here, write nothing, learn
   * from the ticket as they left it */
  self: z.boolean().optional(),
  /** the plan the card showed, so the lesson is about what was seen */
  shown: z
    .object({ rule: z.string().max(120), action: z.record(z.string(), z.unknown()), title: z.string().max(300).optional() })
    .nullable()
    .optional(),
});

/** The feedback loop: the owner's verdict on one proposal. Accept carries the
 * proposal out (the server recomputes it — the client never names the
 * action); every verdict is a labelled example the agreement is counted on. */
export async function POST(req: Request) {
  return withSession(async (userId) => {
    const parsed = BodySchema.safeParse(await readJson(req));
    if (!parsed.success) return invalidBody(parsed.error, "assist/review");
    const { shown, ...rest } = parsed.data;
    const r = await reviewProposal(getDb(), userId, {
      ...rest,
      shown: shown ? { ...shown, action: shown.action as unknown as ProposalAction } : null,
    });
    if ("error" in r) return Response.json({ error: r.error }, { status: r.status });
    if (r.exec && !r.exec.ok) {
      // The toast shows this sentence and nothing else keeps it, so the log
      // needs the card, the rule, the plan and the reason to explain a 422.
      console.warn(
        `[assist/review] plan failed: ${rest.itemId} rule=${r.proposal.rule} plan=${JSON.stringify(r.proposal.action)} error=${r.exec.error}`,
      );
      return Response.json({ error: r.exec.error, proposal: r.proposal }, { status: 422 });
    }
    return Response.json({ ok: true, proposal: r.proposal, did: r.exec?.ok ? r.exec.did : null });
  });
}
