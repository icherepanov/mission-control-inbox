/* ============================================================
 * DecisionClient: the System One (Jev) transport.
 *
 * Why this is not the LLMGateway. Jev is not a chat model: there
 * is no prompt and no completion. A request carries a STATE (the
 * facts) and a set of typed QUESTIONS about it, and the answer is
 * a calibrated probability per question, no text at all. Every
 * question in one request is evaluated in parallel against the
 * same state, so asking twenty costs about what asking one costs.
 * That is why the judge can look at a batch of items in a single
 * call.
 *
 * Two providers speak the identical body: OpenRouter's alpha
 * decisions endpoint (the default) and TypeSafe directly. The alpha
 * endpoint is documented as movable, so the provider is a runtime
 * setting rather than a constant.
 *
 * Only noul (probability) questions are used. The API also takes
 * choice and score, but a noul needs nothing beyond its
 * instructions, so nothing here can fail on a schema detail, and a
 * level is something our own code can derive from probabilities
 * that mean what they say.
 * ============================================================ */

import {
  DECISION_ENDPOINTS,
  DECISION_ROUTE,
  type DecisionProvider,
} from "@mission-control/config";
import { z } from "zod";

export interface NoulQuestion {
  type: "noul";
  /** Read literally. State the question, and name the boundary cases
   * inline: this model does not infer intent from a terse label. */
  instructions: string;
}

export interface DecisionRequest {
  /** the facts, as a string or as JSON the questions refer to */
  state: unknown;
  questions: Record<string, NoulQuestion>;
}

export interface DecisionResult {
  /** question id → probability in [0,1]; a question the service left
   * unanswered is simply absent */
  answers: Record<string, number>;
  model: string;
  /** input tokens billed, when the provider reports them */
  inputTokens?: number;
  /** cost in USD, when the provider reports it */
  cost?: number;
  ms: number;
}

export interface DecisionClient {
  decide(req: DecisionRequest): Promise<DecisionResult>;
  readonly model: string;
  readonly provider: DecisionProvider;
}

/** The judge is never load-bearing: every caller treats this as "no
 * answers" and works without it. */
export class DecisionsUnavailableError extends Error {
  readonly kind: "credential" | "transient" | "request" | "unknown";
  constructor(message: string, kind: DecisionsUnavailableError["kind"] = "unknown") {
    super(message);
    this.name = "DecisionsUnavailableError";
    this.kind = kind;
  }
}

/** A number in [0,1] wherever the provider chose to put it. The two
 * documented shapes for a noul answer are the bare probability and an
 * object carrying it; accept both plus the obvious aliases rather than
 * betting the feature on one field name. */
const NoulAnswerSchema = z.union([
  z.number(),
  z.object({ noul: z.number() }).transform((o) => o.noul),
  z.object({ value: z.number() }).transform((o) => o.value),
  z.object({ probability: z.number() }).transform((o) => o.probability),
  z.object({ score: z.number() }).transform((o) => o.score),
]);

const ResponseSchema = z.object({
  model: z.string().optional(),
  answers: z.record(z.string(), z.unknown()).default({}),
  usage: z
    .object({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
      cost: z.number().optional(),
    })
    .partial()
    .optional(),
});

function parseAnswers(raw: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, value] of Object.entries(raw)) {
    const parsed = NoulAnswerSchema.safeParse(value);
    if (!parsed.success) continue;
    const n = parsed.data;
    if (!Number.isFinite(n) || n < 0 || n > 1) continue;
    out[id] = n;
  }
  return out;
}

/** Jev answers in well under a second; anything past this is a hung
 * connection, and the sweep it sits inside has its own budget. */
const DEFAULT_TIMEOUT_MS = 12_000;

export interface DecisionClientOptions {
  apiKey: string;
  provider?: DecisionProvider;
  model?: string;
  timeoutMs?: number;
  /** injected in tests, so nothing here hits the network under test */
  fetchImpl?: typeof fetch;
  /** overrides the provider endpoint; the alpha path may move */
  endpoint?: string;
}

export function createDecisionClient(opts: DecisionClientOptions): DecisionClient {
  const provider = opts.provider ?? DECISION_ROUTE.provider;
  const model = opts.model?.trim() || DECISION_ROUTE.model;
  /* The OpenRouter decisions endpoint is documented as alpha and movable, so
   * the path is overridable without a code change: an explicit option first,
   * then DECISIONS_ENDPOINT from the environment, then the built-in default.
   * The env form is also what lets the whole judge pass be driven against a
   * local stub, which is the only way to exercise it without a live key. */
  const url = opts.endpoint ?? process.env.DECISIONS_ENDPOINT ?? DECISION_ENDPOINTS[provider];
  const doFetch = opts.fetchImpl ?? fetch;

  return {
    model,
    provider,
    async decide({ state, questions }) {
      if (!Object.keys(questions).length) {
        return { answers: {}, model, ms: 0 };
      }
      const started = Date.now();
      let res: Response;
      try {
        res = await doFetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${opts.apiKey}`,
          },
          body: JSON.stringify({ model, state, questions }),
          signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
        });
      } catch (e) {
        // a timeout or a dropped connection is the next sweep's problem
        throw new DecisionsUnavailableError(
          e instanceof Error ? e.message : "decisions request failed",
          "transient",
        );
      }
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        const detail = body.slice(0, 200) || `HTTP ${res.status}`;
        // 401/403 needs a person with a key; 429/5xx fixes itself; 422 means
        // this request was malformed and retrying it changes nothing
        const kind =
          res.status === 401 || res.status === 403
            ? "credential"
            : res.status === 422 || res.status === 400
              ? "request"
              : res.status === 429 || res.status >= 500
                ? "transient"
                : "unknown";
        throw new DecisionsUnavailableError(`decisions ${res.status}: ${detail}`, kind);
      }
      const json = ResponseSchema.safeParse(await res.json().catch(() => null));
      if (!json.success) {
        throw new DecisionsUnavailableError("decisions reply did not parse", "unknown");
      }
      return {
        answers: parseAnswers(json.data.answers),
        model: json.data.model ?? model,
        inputTokens: json.data.usage?.input_tokens,
        cost: json.data.usage?.cost,
        ms: Date.now() - started,
      };
    },
  };
}
