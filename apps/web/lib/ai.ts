import type { InstanceConfig } from "@mission-control/config";
import type { Enricher } from "@mission-control/core";
import { resolveAiSetup, type AiSetup, type Db } from "@mission-control/db";

/* ============================================================
 * Runtime AI setup: active provider profile + per-task model
 * overrides live in app_settings ("ai.routing"), API keys in the
 * encrypted connections table (env vars as fallback). Resolution
 * lives in @mission-control/db (shared with jobs); this wraps it
 * with the enricher construction for API routes.
 * ============================================================ */

export { aiRoutingKeyFor, type AiSetup, type AiRoutingSetting } from "@mission-control/db";

export async function getAiSetup(db: Db, userId: string): Promise<AiSetup> {
  return resolveAiSetup(db, userId);
}

export async function buildEnricher(
  db: Db,
  userId: string,
  cfg: InstanceConfig,
): Promise<{ enricher: Enricher; setup: AiSetup }> {
  const setup = await resolveAiSetup(db, userId);
  const { createEnricher, createAiSdkGateway } = await import(
    "@mission-control/enrichment"
  );
  const gateway = createAiSdkGateway({ keys: setup.keys, routes: setup.routes });
  return { enricher: createEnricher(cfg, gateway), setup };
}

/**
 * The gateway an AI route runs on, or the 503 every one of them answers with.
 * The thrown Response rides out through withSession exactly like
 * requireConnectedSource's does.
 */
export async function requireAiGateway(
  db: Db,
  userId: string,
): Promise<{ gateway: import("@mission-control/enrichment").LLMGateway; setup: AiSetup }> {
  const setup = await resolveAiSetup(db, userId);
  if (!setup.available) {
    throw Response.json({ error: "AI unavailable", unavailable: true }, { status: 503 });
  }
  const { createAiSdkGateway } = await import("@mission-control/enrichment");
  return { gateway: createAiSdkGateway({ keys: setup.keys, routes: setup.routes }), setup };
}
