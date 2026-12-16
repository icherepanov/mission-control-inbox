import { READ_MARK_CAP } from "../limits";
import { tsToMs } from "../normalize";
import type { SweepState } from "./state";

// external-read reconciliation: per-channel read cursors. If the owner
// opened a conversation in Slack (last_read >= an item's last message),
// that card was handled there and should auto-resolve. Best-effort per
// channel; only channels touched by this sweep are checked.
export async function reconcileReadCursors(s: SweepState): Promise<{
  readMarks: { channel: string; lastReadTs: number }[];
  warnings: string[];
}> {
  const { client, pool, dmChannels, groupsMissingScope } = s;
  const readMarks: { channel: string; lastReadTs: number }[] = [];
  const warnings: string[] = [];
  if (groupsMissingScope) {
    warnings.push(
      "Slack token predates the usergroups:read permission — mentions of a group you are in (like @marketing) do not show up here. Reconnect Slack once to fix it.",
    );
  }
  if (client.conversations.info) {
    // the 25 budget is a Tier-3 rate-limit bound, not a correctness bound —
    // so spend it on the conversations most likely to hold a card, newest
    // activity first, instead of whatever order the pool happened to be in
    const lastActivity = new Map<string, number>();
    for (const m of pool) {
      lastActivity.set(m.channelId, Math.max(lastActivity.get(m.channelId) ?? 0, m.tsMs));
    }
    /* Every DM the search named, INCLUDING the ones dmSeen skipped. The skip
     * is the whole scenario this reconciliation exists for: the owner reads a
     * conversation in Slack and nothing new arrives, so the next sweep has no
     * history to fetch and the channel never reaches the pool. Without this its
     * read cursor would never be asked for again and the card would stay in the
     * feed. A quiet conversation is exactly the one whose cursor matters. */
    for (const [channelId, { newestMs }] of dmChannels) {
      if (!lastActivity.has(channelId)) lastActivity.set(channelId, newestMs);
    }
    const byRecency = [...lastActivity.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => id);
    const asked = byRecency.slice(0, READ_MARK_CAP);
    let infoErr: string | null = null;
    for (const channel of asked) {
      try {
        const info = await client.conversations.info({ channel });
        const lastRead = info.channel?.last_read;
        if (lastRead && parseFloat(lastRead) > 0) {
          readMarks.push({ channel, lastReadTs: tsToMs(lastRead) });
        }
      } catch (e) {
        // per-channel best effort, but a SILENT failure here would disable
        // inbound read-sync with no trace, so the first error gets named
        if (!infoErr) infoErr = e instanceof Error ? e.message : String(e);
      }
    }
    // same reasoning as the links line: a cursor that silently fails to arrive
    // looks exactly like a conversation the owner never opened
    console.log(
      `[slack] readMarks: asked=${asked.length} got=${readMarks.length}` +
        (infoErr ? ` firstError=${infoErr}` : ""),
    );
    if (infoErr) {
      // Typical case: a token without channels:read / groups:read. DMs
      // (im:read) keep clearing, channel mention cards never do.
      warnings.push(
        /missing_scope/i.test(infoErr)
          ? "Slack token predates the channels:read / groups:read permissions — reading a channel in Slack cannot clear its cards here (DMs still clear). Reconnect Slack once to fix it."
          : `Slack read cursors unavailable (${infoErr}) — conversations you read in Slack may not clear here until this resolves.`,
      );
    }
  }
  return { readMarks, warnings };
}
