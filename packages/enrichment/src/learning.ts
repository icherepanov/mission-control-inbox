/* ============================================================
 * The nightly style pass. Distills the owner's own approved drafts into a
 * short writing-style profile, which reply drafting picks up through the
 * MemorySnapshot. The model sees the owner's drafts only, never anyone
 * else's message bodies.
 * ============================================================ */

import type { InstanceConfig } from "@mission-control/config";
import type { LLMGateway } from "./gateway";
import { parseJsonObject } from "./parse";

export interface StyleExample {
  kind: string;
  text: string;
}

/** Fewer approved drafts than this say nothing reliable about a style. */
export const MIN_STYLE_EXAMPLES = 3;

function buildSystemPrompt(cfg: InstanceConfig): string {
  return `You distill ${cfg.owner.name}'s writing style (${cfg.owner.role} at ${cfg.owner.company}) from replies ${cfg.owner.firstName} approved and sent.
Write a WRITING STYLE PROFILE: 3-6 short bullets covering tone, greeting/sign-off habits, sentence length and language use. Describe only what the examples show.

Respond with ONLY a JSON object, no prose, no markdown fences:
{"styleProfile":"<bullets>"}`;
}

/** The style profile for these examples, or "" when there are too few or
 * the model's answer is unusable. */
export async function distillStyleProfile(
  cfg: InstanceConfig,
  gateway: LLMGateway,
  examples: StyleExample[],
): Promise<string> {
  if (examples.length < MIN_STYLE_EXAMPLES) return "";
  const raw = await gateway.complete({
    system: buildSystemPrompt(cfg),
    prompt: JSON.stringify({ examples }),
    // the routing key the saved model settings use for this pass
    task: "learning_pass",
  });
  const obj = parseJsonObject(raw);
  return typeof obj?.styleProfile === "string" ? obj.styleProfile.trim().slice(0, 1200) : "";
}
