import { personName } from "@mission-control/core";
import { slackHost, slackPermalink } from "../permalink";
import type { SweepState } from "./state";

/* (c) resolve people-mentions in message text. cleanSlack turns an
 * unresolved <@U…> into the anonymous "@user", so the card would lose WHO.
 * Non-owner ids become "@FirstName" (names are cached across the sweep);
 * the owner's id stays raw so cleanSlack still renders @me. */
export async function resolvePeopleMentions(s: SweepState): Promise<void> {
  const { ownerSlackId, pool, resolveName } = s;
  const mentionIdRe = /<@([A-Z0-9]+)(?:\|[^>]*)?>/g;
  const mentionIds = new Set<string>();
  for (const m of pool) {
    for (const hit of m.text.matchAll(mentionIdRe)) {
      if (hit[1] !== ownerSlackId) mentionIds.add(hit[1]);
    }
  }
  const mentionNames = new Map<string, string>();
  await Promise.all(
    [...mentionIds].map(async (id) => {
      mentionNames.set(id, await resolveName(id));
    }),
  );
  for (const m of pool) {
    m.text = m.text.replace(mentionIdRe, (full, id: string) => {
      if (id === ownerSlackId) return full;
      const resolved = mentionNames.get(id);
      if (!resolved || resolved === id) return full; // lookup failed → cleanSlack fallback
      return "@" + (personName(resolved).split(/\s+/)[0] || resolved);
    });
  }
}

/* (d) give every message a permalink, so a card can open the exact message in
 * Slack. Only search matches arrive with one; conversations.history returns
 * none. The archive URL is derivable, so this adds no per-message call:
 * the workspace origin comes from a permalink this sweep already has, else
 * from one auth.test, and then rides in the cursor. */
export async function linkMessages(
  s: SweepState,
  prev: { teamHost?: string },
): Promise<string | undefined> {
  const { client, pool } = s;
  let teamHost = slackHost(prev.teamHost);
  if (!teamHost) {
    for (const m of pool) {
      teamHost = slackHost(m.permalink);
      if (teamHost) break;
    }
  }
  if (!teamHost && client.auth) {
    try {
      const who = await client.auth.test();
      teamHost = slackHost(who.url);
      if (!teamHost) console.warn("[slack] auth.test gave no usable archive host");
    } catch (err) {
      // links are enrichment: without a host the card still carries the
      // conversation, it just cannot deep-link into Slack
      console.warn("[slack] auth.test failed:", err instanceof Error ? err.message : err);
    }
  }
  let linked = 0;
  if (teamHost) {
    for (const m of pool) {
      if (m.permalink) continue;
      m.permalink = slackPermalink(teamHost, m);
      if (m.permalink) linked++;
    }
  }
  // one line per sweep, because a link that silently fails to materialize looks
  // exactly like a link that was never asked for
  console.log(
    `[slack] links: host=${teamHost ?? "unknown"} synthesized=${linked}/${pool.length}`,
  );
  return teamHost;
}
