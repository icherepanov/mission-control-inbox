import { z } from "zod";
import { CanonicalItemSchema, DigestSchema } from "./contracts";

/* ============================================================
 * Event spine. Append-only `events` table; every
 * component publishes/subscribes typed events. Versioned via
 * the `v` field; replay must be supported.
 * ============================================================ */

export const EVENT_TYPES = [
  "item.ingested",
  "item.updated",
  "item.enriched",
  "decision.made",
  "action.executed",
  "item.resolved_externally",
  "rule.updated",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const EventPayloadSchemas = {
  "item.ingested": z.object({ item: CanonicalItemSchema }),
  "item.updated": z.object({
    itemId: z.string(),
    patch: z.record(z.string(), z.unknown()),
  }),
  "item.enriched": z.object({ itemId: z.string(), digest: DigestSchema }),
  "decision.made": z.object({
    itemId: z.string(),
    action: z.string(),
    meta: z.record(z.string(), z.unknown()).default({}),
  }),
  "action.executed": z.object({
    actionId: z.string(),
    result: z.record(z.string(), z.unknown()),
    externalRef: z.string().optional(),
  }),
  "item.resolved_externally": z.object({
    itemId: z.string(),
    evidence: z.string(),
  }),
  "rule.updated": z.object({
    ruleId: z.number(),
    version: z.number(),
    diff: z.unknown(),
    approvedBy: z.string(),
  }),
} satisfies Record<EventType, z.ZodTypeAny>;

export type EventPayload<T extends EventType> = z.infer<
  (typeof EventPayloadSchemas)[T]
>;

export interface SpineEvent<T extends EventType = EventType> {
  id?: number;
  v: number;
  type: T;
  payload: EventPayload<T>;
  createdAt?: Date;
}

export function makeEvent<T extends EventType>(
  type: T,
  payload: EventPayload<T>,
): SpineEvent<T> {
  const schema = EventPayloadSchemas[type];
  return { v: 1, type, payload: schema.parse(payload) as EventPayload<T> };
}
