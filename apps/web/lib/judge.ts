import type { InstanceConfig } from "@mission-control/config";
import type { CanonicalItem } from "@mission-control/core";
import type { AiSetup, JudgeRunner } from "@mission-control/db";

/* ============================================================
 * The judge, assembled for a request: key + route from the same
 * per-user AI setup the LLM gateway uses, questions and transport
 * from @mission-control/enrichment.
 *
 * Returns null whenever the judge cannot or should not run (mode
 * off, no key for the chosen path). Every caller treats null as
 * "behave exactly as before", so nothing about the product depends
 * on this being reachable.
 * ============================================================ */

export async function buildJudgeRunner(
  setup: AiSetup,
  cfg: InstanceConfig,
  ownerFirst?: string,
): Promise<JudgeRunner | null> {
  if (!setup.judge.available || !setup.judge.key) return null;
  const { createDecisionClient, judgeItems } = await import("@mission-control/enrichment");
  const client = createDecisionClient({
    apiKey: setup.judge.key,
    provider: setup.judge.route.provider,
    model: setup.judge.route.model,
  });
  const domain = cfg.owner.email?.split("@")[1];
  return {
    run: (items: CanonicalItem[]) =>
      judgeItems(items, client, {
        // English throughout: the model's own documentation says English is
        // its primary language, and the questions are fixed text anyway
        ownerFirst: ownerFirst ?? cfg.owner.firstName,
        ownDomain: domain,
      }),
  };
}

