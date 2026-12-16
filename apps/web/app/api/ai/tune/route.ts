import { getDb } from "@mission-control/db";
import { z } from "zod";
import { requireAiGateway } from "@/lib/ai";
import { getTeamDirectory } from "@/lib/roster";
import { resolveUserConfig } from "@/lib/services";
import { withSession } from "@/lib/session";
import { invalidBody, readJson, serverError } from "@/lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BodySchema = z.object({
  /** the question they were answering, so a one-word answer lands in the right list */
  question: z.string().min(1).max(200),
  /** what they said, transcribed (or typed) */
  transcript: z.string().min(1).max(4000),
});

/**
 * Turn one answer from the tuning interview into a set of proposed chips.
 *
 * Read-only on purpose: this route never writes a profile. The person edits the
 * chips and saves them through PUT /api/profile, which is where the shape and
 * the org-only refusal live. Nothing about their feed changes until they do.
 */
export async function POST(req: Request) {
  return withSession(async (userId) => {
    const parsed = BodySchema.safeParse(await readJson(req));
    if (!parsed.success) {
      return invalidBody(parsed.error, "ai/tune");
    }
    const db = getDb();
    try {
      const cfg = await resolveUserConfig(db, userId);
      const { gateway } = await requireAiGateway(db, userId);
      // the roster lets the model spell a half-heard colleague's name the way
      // Linear and Slack spell it, instead of guessing
      const directory = await getTeamDirectory(db, userId).catch(() => []);
      const teamNames = directory
        .map((m) => m.name)
        .filter(Boolean)
        .slice(0, 40)
        .join(", ");
      const { interpretTuningAnswer } = await import("@mission-control/enrichment");
      const proposal = await interpretTuningAnswer({
        gateway,
        cfg,
        transcript: parsed.data.transcript,
        question: parsed.data.question,
        teamNames: teamNames || cfg.teamNames,
      });
      return Response.json({ proposal, transcript: parsed.data.transcript });
    } catch (e) {
      return serverError(e, "ai/tune");
    }
  });
}
