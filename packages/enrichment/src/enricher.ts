/* ============================================================
 * Enricher port implementation. Batches are pre-sliced
 * by the caller; digest() validates every reply object and never
 * throws on a partially-bad reply.
 * ============================================================ */

import type {
  CanonicalItem,
  Digest,
  DigestAction,
  DigestType,
  Enricher,
} from "@mission-control/core";
import { DIGEST_TYPES, digestType, readableText } from "@mission-control/core";
import type { InstanceConfig } from "@mission-control/config";
import { createAiSdkGateway, type LLMGateway } from "./gateway";
import { parseDigestArray } from "./parse";
import {
  buildActionSystemPrompt,
  buildDigestSystemPrompt,
  buildItemPayload,
  ownDomain,
  taskForKind,
} from "./prompts";

const DIGEST_ACTIONS: readonly DigestAction[] = [
  "reply",
  "create_task",
  "review",
  "decide",
  "approve",
  "read",
];

const GIST_CAP = 150;
/** One line in Glance. The prompt asks for 70; this is the safety net. */
const LINE_CAP = 90;
const ASK_CAP = 110;
/** The brief IS the card (the raw description is collapsed), so it gets room
 * for the substance. */
const CONTEXT_CAP = 900;
/** One fact is one short line; four is the most a glance takes in. */
const FACT_CAP = 120;
/** 2 for a message, 4 for a Linear task (two decisions, open, the owner's
 * part). More than a few facts read as noise. */
const MAX_FACTS = 4;

/** Cap that never cuts mid-word: trim at the last sentence end, else the last
 * word boundary. A safety net for a runaway reply, not a formatting tool. */
function capProse(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (sentence > max * 0.5) return cut.slice(0, sentence + 1);
  const word = cut.lastIndexOf(" ");
  return (word > max * 0.5 ? cut.slice(0, word) : cut).trimEnd() + "…";
}

/** One line as the card shows it: the model's stray markdown ("`page:explore`",
 * "**Goal**") would print as typed, so it goes, and so do line breaks. */
const plain = (t: string) => readableText(t).replace(/\s+/g, " ");

/** Validate one raw reply object against the batch; null = skip. */
function validateDigestEntry(
  entry: unknown,
  batchIds: ReadonlySet<string>,
  seen: ReadonlySet<string>,
): (Digest & { id: string }) | null {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return null;
  const o = entry as Record<string, unknown>;

  const id = o.id;
  if (typeof id !== "string" || !batchIds.has(id) || seen.has(id)) return null;

  if (typeof o.gist !== "string" || o.gist.trim() === "") return null;
  const gist = capProse(o.gist, GIST_CAP);

  const ask = typeof o.ask === "string" ? capProse(o.ask, ASK_CAP) : null;
  const context = typeof o.context === "string" ? capProse(o.context, CONTEXT_CAP) : "";

  const action: DigestAction = DIGEST_ACTIONS.includes(o.action as DigestAction)
    ? (o.action as DigestAction)
    : "read";

  const n = Number(o.u);
  const u = (Number.isFinite(n) ? Math.min(3, Math.max(0, Math.trunc(n))) : 0) as 0 | 1 | 2 | 3;

  // the one-line headline: the model's own, or the gist cut at a word. Never
  // absent, so the backfill that looks for briefs without one cannot loop
  const line = capProse(plain(typeof o.line === "string" && o.line.trim() ? o.line : gist), LINE_CAP);
  const type = DIGEST_TYPES.includes(o.type as DigestType)
    ? (o.type as DigestType)
    : digestType({ action, ask, u, context });

  // always written (possibly empty), so the backfill that re-briefs cards
  // without facts cannot loop
  const lineKey = line.toLowerCase();
  const facts = (Array.isArray(o.facts) ? o.facts : [])
    .filter((f): f is string => typeof f === "string" && f.trim().length > 0)
    .map((f) => capProse(plain(f).replace(/^[-•*\s]+/, ""), FACT_CAP))
    .filter((f, i, all) => f.toLowerCase() !== lineKey && all.findIndex((x) => x.toLowerCase() === f.toLowerCase()) === i)
    .slice(0, MAX_FACTS);

  return { id, gist, ask, context, action, u, line, type, facts };
}

/** The owner's corrections, appended to the brief prompt: the model applies
 * what they said it got wrong, from the next brief on. */
function withCorrections(system: string, owner: string, corrections?: string[]): string {
  if (!corrections?.length) return system;
  return `${system}\n\nCORRECTIONS FROM ${owner.toUpperCase()}: things they said were wrong before, in their own words, newest first. Apply each one whenever it fits an item; it outranks the general rules above.\n${corrections
    .slice(0, 20)
    .map((c) => `- ${c}`)
    .join("\n")}`;
}

export function createEnricher(
  cfg: InstanceConfig,
  gateway: LLMGateway = createAiSdkGateway(),
): Enricher {
  return {
    async digest(items: CanonicalItem[], _ctx): Promise<(Digest & { id: string })[]> {
      if (items.length === 0) return [];
      const system = withCorrections(buildDigestSystemPrompt(cfg), cfg.owner.firstName, _ctx?.corrections);
      const payload = items.map((item) => buildItemPayload(item, cfg.owner.firstName, ownDomain(cfg)));
      const prompt = JSON.stringify(payload);

      const raw = await gateway.complete({ system, prompt, task: "digest" });
      const entries = parseDigestArray(raw);

      const batchIds = new Set(items.map((i) => i.id));
      const seen = new Set<string>();
      const out: (Digest & { id: string })[] = [];
      for (const entry of entries) {
        const digest = validateDigestEntry(entry, batchIds, seen);
        if (digest) {
          seen.add(digest.id);
          out.push(digest);
        }
      }
      return out;
    },

    async runAction(item, kind, ctx): Promise<string> {
      const system = buildActionSystemPrompt(cfg, item, kind, ctx);
      const prompt = JSON.stringify(buildItemPayload(item, cfg.owner.firstName, ownDomain(cfg)));
      const raw = await gateway.complete({ system, prompt, task: taskForKind(kind) });
      return String(raw ?? "").trim();
    },
  };
}
