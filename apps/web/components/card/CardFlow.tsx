"use client";

import { useEffect, useState } from "react";
import { imageUrls, type Msg, type MsgFile } from "@mission-control/core";
import type { FeedCard, FullContent } from "@/lib/types";
import { abs, age, esc, linkify } from "@/lib/textui";
import IssueBody from "../IssueBody";
import RouteChip from "../RouteChip";
import {
  EmailHtml,
  humanSize,
  InlineImage,
  InlineVideo,
  linearImgSrc,
  slackImgSrc,
  type CardImage,
  type CardVideo,
  type MsgMedia,
} from "../card-media";
import Chat from "./Chat";
import { BROWSER_IMAGE_RE, interceptLink, isAutomatedAuthor, looksLikeInvite, PREVIEW_MAX } from "./helpers";
import { InviteTriage, InvoiceApproval } from "./panels";

/* ================= the one-screen flow (no tabs) =================
 * Everything relevant is inline; depth is folded behind small
 * expanders that appear only when there is something behind them:
 *  - latest activity: the newest message(s) — where the news lives
 *  - raw source (original issue / full email / notes): collapsed
 */
export default function CardFlow({
  c,
  fullContent,
  onNeedFull,
  onTriageSaved,
  onToast,
}: {
  c: FeedCard;
  fullContent?: FullContent;
  onNeedFull: () => void;
  onTriageSaved: () => void;
  onToast: (m: string) => void;
}) {
  // A Linear card is either an ISSUE (identifier in sourceMeta.key — has a
  // description, discussion, attachments and routing) or a bare inbox
  // notification with no issue behind it (pull-request review request, project
  // update, document mention). The latter has nothing to fetch or route, so
  // every issue-only affordance keys off this, not off the source alone.
  const isLinearIssue = c.source === "linear" && !!c.sourceMeta.key;
  const [allMsgs, setAllMsgs] = useState(false);
  // The BRIEF is the card. The raw description stays collapsed until asked for
  // (click the summary or press Enter): a full spec on screen would bury the
  // one thing worth reading.
  const [rawOpen, setRawOpen] = useState(false);

  // keyboard bridge from the Stage: F / Enter toggles the details
  useEffect(() => {
    const onDetailsKey = () => setRawOpen((v) => !v);
    window.addEventListener("mc:details-toggle", onDetailsKey);
    return () => window.removeEventListener("mc:details-toggle", onDetailsKey);
  }, [c.id]);

  /* ---- latest activity ---- */
  const baseMsgs = (c.source === "slack" ? c.transcript : c.thread) ?? [];
  const richMsgs =
    isLinearIssue && fullContent?.detail?.comments?.length
      ? fullContent.detail.comments
      : baseMsgs;
  // The newest updates are the most valuable thing on the card, and they live
  // in the overview now, so show the last few rather than a single line.
  const tailCount = 3;
  // A human update outranks an automated one: a bot's long report would fill the
  // whole preview and bury what a person said.
  // Bot messages are still there under "Show earlier".
  // The pool draws from richMsgs, not the stored thread: the sweep clips
  // comment bodies, while the detail fetched on mount carries them in full.
  const humanMsgs = richMsgs.filter((m) => !isAutomatedAuthor(m.from));
  const pool = humanMsgs.length ? humanMsgs : richMsgs;
  // A message that SHARED something has to be on screen, so its screenshots
  // render under it, with its author. Left out of the tail they would land in
  // an anonymous strip at the bottom of the card, as if the person in the last
  // message had shared them.
  const carries = (m: Msg) => (m.files?.length ?? 0) > 0 || (m.images?.length ?? 0) > 0;
  const previewMsgs = pool
    .filter((m, i) => i >= pool.length - tailCount || carries(m))
    .slice(-PREVIEW_MAX);
  const shown = allMsgs ? richMsgs : previewMsgs;
  const shownSet = new Set(shown);
  // linear ships only the last 5 comments on the card — there may be more
  const mayHaveMore = isLinearIssue && baseMsgs.length >= 5 && !fullContent?.detail;
  const hiddenCount = Math.max(richMsgs.length - shown.length, 0);

  const expandMsgs = () => {
    setAllMsgs(true);
    if (mayHaveMore) onNeedFull();
  };

  /* ---- collapsed raw source ---- */
  // a Linear task shows its description in IssueBody; F folds and unfolds it
  const rawLabel = c.source === "gmail" ? "Full email" : null;
  const rawNeedsFetch =
    (c.source === "gmail" && !fullContent?.full) ||
    (isLinearIssue && !c.full && !fullContent?.detail);
  useEffect(() => {
    if (rawOpen && rawNeedsFetch) onNeedFull();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawOpen, rawNeedsFetch, c.id]);

  // Linear issue cards pull full detail up front so the files/links attached to
  // the issue — and the complete description — are here to review without
  // leaving. A bare notification card has no issue to fetch.
  useEffect(() => {
    if (isLinearIssue && !fullContent?.detail) onNeedFull();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.id]);

  const attachments = isLinearIssue ? (fullContent?.detail?.attachments ?? []) : [];

  /* ---- what was shared, and by whom ----
   * A screenshot means something only next to the sentence it came with, so a
   * file rides with ITS OWN message: the bubble already carries the author and
   * the time. Only media with no message behind it (a Linear description, an
   * issue attachment) or media on a message the card is not showing right now
   * falls back to the card-level strip.
   *
   * Every entry is a FINAL <img> src: each source has its own authenticated,
   * host-pinned proxy (uploads.linear.app / files.slack.com). One dedupe
   * registry spans bubbles and strip, so nothing appears twice. */
  const images: CardImage[] = [];
  const videos: CardVideo[] = [];
  const seenImg = new Set<string>();
  const seenFile = new Set<string>();
  const slackDocs: MsgFile[] = [];
  /** null when this src was already rendered somewhere on the card */
  const asImage = (src: string, human?: { href: string; label?: string }): CardImage | null => {
    if (seenImg.has(src)) return null;
    seenImg.add(src);
    // without a human link the proxy URL is the best we have; a Slack upload
    // carries its permalink, which opens the file in Slack itself
    return { src, href: human?.href ?? src, ...(human?.label ? { label: human.label } : {}) };
  };
  const pushImg = (src: string, human?: { href: string; label?: string }) => {
    const img = asImage(src, human);
    if (img) images.push(img);
  };

  /** the images, videos and documents one message brought with it */
  const mediaOf = (m: Msg): MsgMedia => {
    const imgs: CardImage[] = [];
    const vids: CardVideo[] = [];
    const docs: MsgFile[] = [];
    for (const f of m.files ?? []) {
      if (seenFile.has(f.url)) continue;
      seenFile.add(f.url);
      // Video before image: a clip has a poster frame too, and rendering that
      // would show a frozen still where the whole point was to watch it.
      if (f.videoUrl?.startsWith("https://files.slack.com/")) {
        vids.push({
          src: slackImgSrc(f.videoUrl),
          href: f.url,
          ...(f.thumbUrl?.startsWith("https://files.slack.com/")
            ? { poster: slackImgSrc(f.thumbUrl) }
            : {}),
          label: f.name,
          ...(f.size ? { size: f.size } : {}),
        });
        continue;
      }
      // Prefer Slack's own preview: it is a PNG or JPEG whatever the upload was,
      // and a screenshot can arrive as image/heic, which most browsers do not
      // decode. Without a preview, only formats a browser can actually render
      // go inline; the rest become chips.
      const src = f.thumbUrl ?? f.privateUrl;
      const renderable = !!f.thumbUrl || BROWSER_IMAGE_RE.test(f.mimetype ?? "");
      const img =
        renderable && src?.startsWith("https://files.slack.com/")
          ? asImage(slackImgSrc(src), { href: f.url, label: f.name })
          : null;
      if (img) imgs.push(img);
      else if (!renderable || !src?.startsWith("https://files.slack.com/")) docs.push(f);
    }
    // Linear comments carry their image URLs alongside the text, which marks
    // each one with "[img]"
    for (const u of m.images ?? []) {
      if (!u.startsWith("https://uploads.linear.app/")) continue;
      const img = asImage(linearImgSrc(u));
      if (img) imgs.push(img);
    }
    return { images: imgs, videos: vids, docs };
  };

  // the messages on screen claim their own media FIRST — the strip below only
  // ever gets what no visible message owns
  const shownRows = shown.map((m) => ({ msg: m, media: mediaOf(m) }));

  if (isLinearIssue) {
    const desc = fullContent?.detail?.description ?? c.full ?? "";
    // core's extractor, the same one the adapter uses for comments, so a
    // titled image (`![](url "title")`) shows from either place
    for (const u of imageUrls(desc)) {
      if (u.startsWith("https://uploads.linear.app/")) pushImg(linearImgSrc(u));
    }
    // images posted in COMMENTS — the discussion text shows them as "[img]",
    // the URLs ride alongside each message. The stored thread covers the
    // first paint; the fetched detail completes it.
    for (const m of [...(c.thread ?? []), ...(fullContent?.detail?.comments ?? [])]) {
      for (const u of m.images ?? []) {
        if (u.startsWith("https://uploads.linear.app/")) pushImg(linearImgSrc(u));
      }
    }
    for (const a of attachments) {
      if (/\.(png|jpe?g|gif|webp)(\?|$)/i.test(a.url)) pushImg(linearImgSrc(a.url));
    }
  }
  // Anything shared in a message the card is NOT showing right now (older
  // Slack messages, a comment behind "Show earlier"). It has no bubble to sit
  // under, so it falls back to the strip rather than disappearing.
  for (const m of baseMsgs) {
    if (shownSet.has(m)) continue;
    const { images: imgs, videos: vids, docs } = mediaOf(m);
    images.push(...imgs);
    videos.push(...vids);
    slackDocs.push(...docs);
  }
  const isTriageCard = isLinearIssue && String(c.sourceMeta.statusType ?? "") === "triage";

  return (
    <div onClick={(e) => interceptLink(e)}>
      {/* one-tap routing proposal — triage cards only */}
      {isTriageCard && <RouteChip c={c} onToast={onToast} onRouted={onTriageSaved} />}
      {/* a meeting invitation: the slot judged against the owner's own day,
          answered on the spot */}
      {/* an invoice waiting on approval, answered with the exact words shown */}
      {c.invoiceAsk && (
        <InvoiceApproval c={c} onToast={onToast} onHandled={onTriageSaved} />
      )}
      {looksLikeInvite(c) && (
        <InviteTriage c={c} onToast={onToast} onHandled={onTriageSaved} />
      )}
      {/* without a digest the brief is missing — show the raw snippet */}
      {!c.digest && (
        <p className="plainer" dangerouslySetInnerHTML={{ __html: linkify(esc(c.snippet ?? "")) }} />
      )}

      {/* A Linear task: the whole thing, the way Linear shows it (IssueBody) */}
      {isLinearIssue && (
        <IssueBody
          c={c}
          detail={fullContent?.detail}
          failed={fullContent?.error}
          descOpen={rawOpen}
          onToggleDesc={() => setRawOpen((v) => !v)}
        />
      )}

      {/* THE NEWEST UPDATE LEADS. Where a thread ended up is the most valuable
          thing on the card, so it sits in the overview and never needs a click
          to reach, newest message first and earlier ones below it. The rows
          are built oldest-first so a file is claimed by the first message that
          shared it; only the display is reversed. */}
      {!isLinearIssue && shown.length > 0 && (
        <div className="flowsec">
          <Chat
            msgs={[...shownRows].reverse().map(({ msg: m, media }) => ({
              from: m.from,
              me: m.me,
              ts: m.ts,
              text: m.text,
              media,
              carried: carries(m),
            }))}
          />
          {!allMsgs && (hiddenCount > 0 || mayHaveMore) && (
            <button className="ghost small showmore" onClick={expandMsgs}>
              Show {hiddenCount > 0 ? `${hiddenCount} earlier` : "full discussion"} ⏷
            </button>
          )}
          {allMsgs && mayHaveMore && !fullContent?.detail && (
            <div className="inlineload">
              <div className="minispin"></div> Loading discussion…
            </div>
          )}
        </div>
      )}

      {/* images attached to the task, previewed inline */}
      {/* a Linear task shows its pictures inside its description and comments */}
      {!isLinearIssue && images.length > 0 && (
        <div className="flowsec">
          <div className="flowlabel">Images</div>
          <div className="cardimgs">
            {images.slice(0, 6).map((im) => (
              <InlineImage key={im.src} img={im} />
            ))}
          </div>
        </div>
      )}

      {/* clips shared in a message the card is not showing right now — the ones
          it IS showing play under their own bubble, next to what was said */}
      {videos.length > 0 && (
        <div className="flowsec">
          <div className="flowlabel">Video</div>
          <div className="cardimgs">
            {videos.slice(0, 3).map((v) => (
              <InlineVideo key={v.src} v={v} />
            ))}
          </div>
        </div>
      )}

      {/* the raw source, opt-in: the brief above already carries the substance */}
      {rawLabel && (
        <details
          className="rawsec"
          open={rawOpen}
          onToggle={(e) => setRawOpen((e.currentTarget as HTMLDetailsElement).open)}
        >
          <summary>
            {rawLabel} <span className="kbd">F</span>
          </summary>
          {/* rawOpen gates the body: a <details> that is CLOSED still renders
              its children, and a frame laid out there has no height to measure.
              Mounting only when open also means the email is parsed the moment
              it's asked for. */}
          {c.source === "gmail" &&
            rawOpen &&
            (fullContent?.full?.length ? (
              // Each message renders its DESIGNED version when the email has
              // one — the sanitized HTML body in a sandboxed frame — and falls
              // back to the plaintext bubble when it doesn't.
              // newest email first, like the preview above
              <div className="emailfull">
                {[...fullContent.full].reverse().map((m, i) =>
                  m.html ? (
                    <div key={i} className="emailmsg">
                      <div className="h">
                        <b>{m.me ? "Me" : m.from}</b>
                        {m.ts ? " · " + age(m.ts) + " · " + abs(m.ts) : ""}
                      </div>
                      <EmailHtml html={m.html} />
                    </div>
                  ) : (
                    <Chat key={i} msgs={[m]} />
                  ),
                )}
              </div>
            ) : fullContent?.error ? (
              <div className="whyline">{fullContent.error}</div>
            ) : (
              <div className="inlineload">
                <div className="minispin"></div> Loading full email…
              </div>
            ))}
        </details>
      )}

      {/* the artifact to review: files & links attached to the issue (Linear)
          or shared in the conversation (Slack), so the whole review happens
          in-tool (open → read → Done) */}
      {attachments.length + slackDocs.length > 0 && (
        <div className="flowsec">
          <div className="flowlabel">Files &amp; links</div>
          <div className="attachlist">
            {attachments.map((a, i) => (
              <a key={i} className="attachitem" data-ext={a.url} title={a.url}>
                <span className="attachicon">↗</span>
                <span className="attachtitle">{a.title || a.url}</span>
              </a>
            ))}
            {slackDocs.map((f) => (
              <a key={f.url} className="attachitem" data-ext={f.url} title="Opens in Slack">
                <span className="attachicon">↗</span>
                <span className="attachtitle">
                  {f.name}
                  {f.size ? <span className="attachmeta"> · {humanSize(f.size)}</span> : null}
                </span>
              </a>
            ))}
          </div>
        </div>
      )}

    </div>
  );
}
