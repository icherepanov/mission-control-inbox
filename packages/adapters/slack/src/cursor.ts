import { z } from "zod";

export const CursorSchema = z.object({
  lastSweep: z.number().optional(),
  /** channelId -> newest message ts (ms) this sweep already ingested. Search
   * tells us the newest ts per conversation in ONE call, so a conversation with
   * nothing newer needs no history call at all: the steady-state sweep costs one
   * search instead of one request per active DM, every 60 seconds. */
  dmSeen: z.record(z.string(), z.number()).optional(),
  /** workspace archive origin ("https://acme.slack.com"), so the message links
   * cost one auth.test per workspace instead of one per sweep */
  teamHost: z.string().optional(),
  /** which generation of the message-PARSING work this cursor has been
   * through; see LINK_CURSOR_V */
  linkV: z.number().optional(),
});
export type SlackCursor = z.infer<typeof CursorSchema>;

/** Bumping this makes the NEXT sweep ignore dmSeen once and read every active
 * conversation in full. Bump it when message parsing or linking changes:
 * dmSeen skips a conversation with nothing new, and a skipped conversation is
 * never regrouped, so its stored card would keep the old text and link until
 * somebody writes there again. One full pass costs one history call per active
 * conversation, once. */
export const LINK_CURSOR_V = 2;
