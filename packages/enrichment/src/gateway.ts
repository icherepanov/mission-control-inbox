/* ============================================================
 * LLMGateway: all model calls go through the Vercel AI
 * SDK. The model for each call is chosen per task from
 * config/models.config.ts (routeFor) unless the caller passes
 * runtime routes (active profile + overrides from app settings).
 * Providers: anthropic and openai; keys come from the caller
 * (DB-stored connections) or the environment.
 * ============================================================ */

import { generateText, type LanguageModel } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { routeFor, type AiTask, type ModelRoute } from "@mission-control/config";

export interface LLMGateway {
  complete(opts: { system: string; prompt: string; task: AiTask }): Promise<string>;
}

/** The slice of an AI SDK provider the gateway needs: model id →
 * language model. The real Anthropic/OpenAI providers satisfy it;
 * contract tests inject a fake (e.g. MockLanguageModelV4) so they
 * never hit the network. */
export type LanguageModelClient = (modelId: string) => LanguageModel;

/** Thrown by the AI SDK gateway when it cannot serve a request
 * (missing API key for the routed provider, or a provider this
 * gateway has no client for). */
export class EnricherUnavailableError extends Error {
  constructor(message = "Enricher unavailable: ANTHROPIC_API_KEY is not set") {
    super(message);
    this.name = "EnricherUnavailableError";
  }
}

export interface GatewayOptions {
  /** provider API keys; falls back to ANTHROPIC_API_KEY / OPENAI_API_KEY env */
  keys?: { anthropic?: string; openai?: string };
  /** runtime task routing (active profile + overrides); falls back to routeFor() */
  routes?: Partial<Record<AiTask, ModelRoute>>;
  /** per-call deadline; see DEFAULT_TIMEOUT_MS */
  timeoutMs?: number;
}

/** Per-call deadline. Every model path (digest, routing, tuning,
 * nightly learning) goes through this gateway. Without one, a single hung
 * provider request holds a cron invocation until the platform kills it,
 * and every other user's sweep in the same fan-out dies with it. */
const DEFAULT_TIMEOUT_MS = 45_000;

/**
 * Gateway over an injected model client: routes the model by task and
 * runs the call through the AI SDK's generateText. Contract tests pass
 * a fake client here; production wraps it below.
 */
export function createAiSdkGatewayWithClient(
  client: LanguageModelClient,
  routes?: Partial<Record<AiTask, ModelRoute>>,
  timeoutMs?: number,
): LLMGateway {
  return {
    async complete({ system, prompt, task }) {
      const route = routes?.[task] ?? routeFor(task);
      const { text } = await generateText({
        model: client(route.model),
        system,
        prompt,
        abortSignal: AbortSignal.timeout(timeoutMs ?? DEFAULT_TIMEOUT_MS),
        // one retry, not the SDK's default of two: the caller (enrichPending)
        // has its own budget and a stuck route should fail fast
        maxRetries: 1,
      });
      return text;
    },
  };
}

/**
 * Production gateway: picks the provider per task route (anthropic or
 * openai), constructs it with the given or env API key.
 */
export function createAiSdkGateway(options: GatewayOptions = {}): LLMGateway {
  return {
    async complete(opts) {
      const route = options.routes?.[opts.task] ?? routeFor(opts.task);

      let client: LanguageModelClient;
      if (route.provider === "anthropic") {
        const apiKey = options.keys?.anthropic ?? process.env.ANTHROPIC_API_KEY;
        if (!apiKey) throw new EnricherUnavailableError();
        const provider = createAnthropic({ apiKey });
        client = (modelId) => provider(modelId);
      } else if (route.provider === "openai") {
        const apiKey = options.keys?.openai ?? process.env.OPENAI_API_KEY;
        if (!apiKey) {
          throw new EnricherUnavailableError(
            "Enricher unavailable: OPENAI_API_KEY is not set (task routed to openai)",
          );
        }
        const provider = createOpenAI({ apiKey });
        client = (modelId) => provider(modelId);
      } else {
        throw new EnricherUnavailableError(
          `Enricher unavailable: no client configured for provider "${route.provider}" (task "${opts.task}")`,
        );
      }

      return createAiSdkGatewayWithClient(
        client,
        { [opts.task]: route },
        options.timeoutMs,
      ).complete(opts);
    },
  };
}
