/* ============================================================
 * Model routing. task → provider/model. All model
 * calls go through the AI SDK provider registry so any task can
 * be switched to openai/google/ollama by editing this file only.
 *
 * Two built-in profiles ship: anthropic (default) and openai.
 * The active profile + per-task model overrides are runtime
 * settings (app_settings key "ai.routing", editable on the
 * Connections screen); these maps are the defaults.
 * ============================================================ */

/* The tiers, by what the call actually needs — cost follows complexity:
 *   digest        — bulk summarization, runs on every new item     → cheap
 *   extract       — mechanical structured extraction from provided
 *                   text (no judgment, no writes): tuning
 *                   answers                                         → cheap
 *   draft_reply   — text a human will send under their own name    → strong
 *   decide        — judgment with write consequences: routing
 *                   suggestions                                     → strong
 *   review        — kept for stored overrides, nothing calls it       → strong
 *   learning_pass — nightly, low volume                             → strong */
export type AiTask = "digest" | "extract" | "draft_reply" | "decide" | "review" | "learning_pass";

export interface ModelRoute {
  provider: "anthropic" | "openai" | "google" | "ollama";
  model: string;
}

export const MODELS: Record<AiTask, ModelRoute> = {
  digest: { provider: "anthropic", model: "claude-haiku-4-5" },
  extract: { provider: "anthropic", model: "claude-haiku-4-5" },
  draft_reply: { provider: "anthropic", model: "claude-sonnet-5" },
  decide: { provider: "anthropic", model: "claude-sonnet-5" },
  review: { provider: "anthropic", model: "claude-sonnet-5" },
  learning_pass: { provider: "anthropic", model: "claude-sonnet-5" },
};

export type AiProviderProfile = "anthropic" | "openai";

export const MODEL_PROFILES: Record<AiProviderProfile, Record<AiTask, ModelRoute>> = {
  anthropic: MODELS,
  openai: {
    digest: { provider: "openai", model: "gpt-5.4-mini" },
    extract: { provider: "openai", model: "gpt-5.4-mini" },
    draft_reply: { provider: "openai", model: "gpt-5.5" },
    decide: { provider: "openai", model: "gpt-5.5" },
    review: { provider: "openai", model: "gpt-5.5" },
    learning_pass: { provider: "openai", model: "gpt-5.5" },
  },
};


export function routeFor(task: AiTask): ModelRoute {
  return MODELS[task];
}

/** Routes for a profile with optional per-task model-name overrides. */
export function routesForProfile(
  profile: AiProviderProfile,
  overrides: Partial<Record<AiTask, string>> = {},
): Record<AiTask, ModelRoute> {
  const base = MODEL_PROFILES[profile] ?? MODELS;
  const out = {} as Record<AiTask, ModelRoute>;
  for (const task of Object.keys(base) as AiTask[]) {
    const model = overrides[task];
    out[task] = model ? { ...base[task], model } : base[task];
  }
  return out;
}

/* ============================================================
 * Decision routing (System One). A DIFFERENT kind of model from
 * the tiers above: Jev takes a state plus typed questions and
 * returns calibrated decisions — no text at all. It can never
 * serve digest/draft_reply (nothing to generate), so it gets its
 * own route rather than a slot in MODEL_PROFILES, and its own
 * client (DecisionClient) rather than the AI SDK gateway.
 * ============================================================ */

/** Where the decisions request goes. OpenRouter is the default (one
 * billing relationship, same body); typesafe is the direct path, kept
 * as the escape hatch because the OpenRouter endpoint is alpha and its
 * docs say it may move. */
export type DecisionProvider = "openrouter" | "typesafe";

export interface DecisionRoute {
  provider: DecisionProvider;
  model: string;
}

/** How much of the product the judge is allowed to touch:
 *   off    — no decision calls at all (default; nothing to pay for)
 *   shadow — calls run and every answer is recorded, but no band,
 *            no clear and no enrichment choice changes. This is how
 *            the thresholds get calibrated against real traffic
 *            before the model is allowed to act.
 *   on     — answers drive urgency, the Gmail clear path and which
 *            items earn an LLM brief. */
export type JudgeMode = "off" | "shadow" | "on";

export const DECISION_ROUTE: DecisionRoute = {
  provider: "openrouter",
  model: "~typesafe/jev-latest",
};

/** Model ids each provider accepts, for the Connections hint. */
export const DECISION_MODELS: Record<DecisionProvider, string[]> = {
  openrouter: ["~typesafe/jev-latest", "typesafe/jev-1.13"],
  typesafe: ["jev-latest", "jev-1.13.0"],
};

export const DECISION_ENDPOINTS: Record<DecisionProvider, string> = {
  // alpha endpoint: same request body as the direct API, OpenRouter key
  openrouter: "https://openrouter.ai/api/alpha/decisions",
  typesafe: "https://api.typesafe.ai/v1/systemone",
};

/** Which stored key a provider authenticates with. */
export const DECISION_KEY_FIELD: Record<DecisionProvider, "openrouterKey" | "typesafeKey"> = {
  openrouter: "openrouterKey",
  typesafe: "typesafeKey",
};

export function decisionRoute(
  provider: DecisionProvider = DECISION_ROUTE.provider,
  model?: string,
): DecisionRoute {
  return { provider, model: model?.trim() || (provider === "openrouter" ? DECISION_ROUTE.model : "jev-latest") };
}
