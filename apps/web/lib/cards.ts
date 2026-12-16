import type { JudgeSignals, Msg, RuleSet } from "@mission-control/core";
import {
  applyDigestUrgency,
  applyJudgeUrgency,
  judgeCurrent,
  defaultPolicy,
  invoiceDecision,
  isFresh,
  isMuteImmune,
  muteKey,
  personName,
  senderOrg,
  readableText,
} from "@mission-control/core";
import { gmailThreadUrl } from "@mission-control/adapter-gmail";
import type { FeedItem } from "@mission-control/db";
import type { FeedCard } from "./types";

/** The feed refetches every 60s for every open card — ship only what the
 * card renders inline (the newest tail); the full thread and raw source
 * load on demand via /api/items/[id]/full. */
const FEED_MSGS_CAP = 6;
const tail = (msgs: unknown): Msg[] | undefined =>
  Array.isArray(msgs) && msgs.length ? (msgs.slice(-FEED_MSGS_CAP) as Msg[]) : undefined;

/** Preview messages, cleaned at the display boundary: authors as people rather
 * than addresses, and the markup gone with the lines kept (readableText; the
 * one-line stripMd makes every list a wall and drops code blocks). Doing it
 * here (not only in the adapters) also fixes rows stored earlier: their
 * contentHash has not changed, so a sweep will never rewrite them. */
const namedMsgs = (msgs: Msg[] | undefined): Msg[] | undefined =>
  msgs?.map((m) => ({ ...m, from: personName(m.from), text: readableText(m.text) }));

/** items + digests + policy → cards the stage renders.
 * `viewerEmail` addresses each Gmail link to the viewer's own mailbox.
 * `judge` carries the decision model's answers, already gated by mode — it
 * is empty unless the judge is switched on, and it can only ever raise a
 * band for a card no brief has been written for yet. */
export function buildCards(
  feed: FeedItem[],
  rules: RuleSet,
  ownDomain?: string,
  viewerEmail?: string,
  judge?: ReadonlyMap<string, JudgeSignals>,
): FeedCard[] {
  return feed.map(({ item, digest, digestHash, state, snoozedUntil, doneAt: _doneAt, wokeFromWaiting }) => {
    const scored = defaultPolicy.score(item, rules);
    /* Two urgency layers, and the brief still wins: the judge only speaks for
     * cards it has current answers for, and applyJudgeUrgency starts from
     * whatever the brief already decided. A brief that arrives later replaces
     * the judge's guess without any state to reconcile. */
    const signals = judge?.get(item.id) ?? null;
    const band = applyJudgeUrgency(
      applyDigestUrgency(scored.band, digest, scored.why),
      judgeCurrent(signals, item.contentHash) ? signals : null,
      scored.why,
    );
    const meta = item.sourceMeta as Record<string, unknown>;
    return {
      id: item.id,
      source: item.source,
      kind: item.kind,
      title: item.title,
      // one normalization point for every surface (card, queue, toasts) — and it
      // also cleans rows stored before this existed, with no re-sweep
      fromName: personName(item.from.name),
      ...(senderOrg(item.from.email, ownDomain)
        ? { fromOrg: senderOrg(item.from.email, ownDomain)! }
        : {}),
      channel: meta.channel ? String(meta.channel) : undefined,
      ts: item.ts,
      firstTs: item.firstTs,
      createdTs: meta.created ? Number(meta.created) : undefined,
      snippet: item.body.snippet ? readableText(item.body.snippet) : item.body.snippet,
      thread: namedMsgs(tail(item.body.thread)),
      transcript: namedMsgs(tail(item.body.transcript)),
      /* `full` is the whole email body or issue description. The card fetches
       * it on demand (/api/items/<id>/full) the moment it needs it: sending it
       * for every card would nearly double each poll for one visible card. */
      /* Gmail links are rebuilt at the display boundary, exactly like
       * personName above: a row stored with another link format (the /u/0/
       * account index, or the /u/<email>/ slot Gmail answers with "Temporary
       * Error") would otherwise keep serving a dead link until a sweep happened
       * to rewrite it, and a thread already read in Gmail is never swept
       * again. The id carries everything the correct form needs. */
      url:
        item.source === "gmail" && viewerEmail
          ? gmailThreadUrl(viewerEmail, item.id.replace(/^gmail:/, ""))
          : item.urls.canonical,
      // the SAME predicate the never-clear veto uses, so the card can only ever
      // offer the reply buttons on mail the policy agrees is an invoice decision
      ...(invoiceDecision(item) ? { invoiceAsk: true } : {}),
      sourceMeta: meta,
      digest,
      band,
      score: scored.score,
      why: scored.why,
      fresh: isFresh(item, rules, { snoozedUntil, wokeFromWaiting }),
      state,
      snoozedUntil,
      wokeFromWaiting,
      // no muteKey on triage/assigned Linear cards: "Not relevant" there
      // dismisses ONE ticket, it must not teach a mute for the PERSON who
      // filed it, which would hide everything they file. Email/Slack/watch
      // cards keep the sender-mute learning. The rule itself lives in core,
      // next to the scorer that also honours it.
      muteKey: isMuteImmune(item) ? undefined : muteKey(item),
      count: meta.count ? Number(meta.count) : undefined,
      notificationReason: meta.notificationReason ? String(meta.notificationReason) : undefined,
      // a brief is pending when the stored digest was written for older content
      digestPending: state === "open" && band !== "AUTO" && digestHash !== item.contentHash,
    };
  });
}
