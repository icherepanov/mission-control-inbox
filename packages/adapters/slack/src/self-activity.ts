import { z } from "zod";
import type { SelfActivity } from "@mission-control/core";
import { tsToMs } from "./normalize";

/* ============================================================
 * Self-activity detection (Slack Events API shapes)
 * ============================================================ */

const MessageEventSchema = z.object({
  type: z.literal("message"),
  channel: z.string(),
  thread_ts: z.string().optional(),
  ts: z.string(),
  user: z.string(),
});

const ReactionAddedEventSchema = z.object({
  type: z.literal("reaction_added"),
  user: z.string(),
  reaction: z.string(),
  item: z.object({ channel: z.string(), ts: z.string() }),
  event_ts: z.string().optional(),
});

const ACK_REACTIONS = new Set(["+1", "thumbsup", "white_check_mark"]);

/** Unwrap an Events API envelope ({type:"event_callback", event:{...}}). */
function unwrapEvent(event: unknown): unknown {
  if (
    typeof event === "object" &&
    event !== null &&
    (event as { type?: unknown }).type === "event_callback" &&
    typeof (event as { event?: unknown }).event === "object"
  ) {
    return (event as { event: unknown }).event;
  }
  return event;
}

/** Exported for direct unit testing; the adapter method delegates here. */
export function detectSlackSelfActivity(
  event: unknown,
  ownerSlackId: string,
): SelfActivity | null {
  const e = unwrapEvent(event);

  const msg = MessageEventSchema.safeParse(e);
  if (msg.success && msg.data.user === ownerSlackId) {
    // NOTE prefix semantics: dm-window items carry ids of the form
    // "slack:<channel>|chan:<windowStartTs>". A non-threaded owner message
    // resolves the channel-level PREFIX "slack:<channel>|chan" — the
    // resolver is expected to prefix-match dm-window items on it.
    return {
      itemId: `slack:${msg.data.channel}|${msg.data.thread_ts ?? "chan"}`,
      evidence: "owner replied",
      ts: tsToMs(msg.data.ts),
    };
  }

  const re = ReactionAddedEventSchema.safeParse(e);
  if (
    re.success &&
    re.data.user === ownerSlackId &&
    ACK_REACTIONS.has(re.data.reaction)
  ) {
    return {
      itemId: `slack:${re.data.item.channel}|${re.data.item.ts}`,
      evidence: `owner acknowledged with :${re.data.reaction}:`,
      ts: tsToMs(re.data.event_ts ?? re.data.item.ts),
    };
  }

  return null;
}
