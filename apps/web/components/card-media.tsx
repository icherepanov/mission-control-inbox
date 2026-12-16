"use client";

/* ============================================================
 * The inline-media layer every card shares: authenticated proxy
 * URLs (uploads.linear.app / files.slack.com refuse anonymous
 * requests), the image/video previews that admit failure instead
 * of painting an empty box, and their wire types.
 *
 * The per-render dedupe registry (asImage/mediaOf in card/CardFlow.tsx)
 * deliberately does NOT live here: it closes over CardFlow state
 * that spans chat bubbles and the card-level strip.
 * ============================================================ */

import { useEffect, useRef, useState } from "react";
import type { MsgFile } from "@mission-control/core";

/* proxy Linear's authenticated upload URLs through our session */
export function linearImgSrc(u: string): string {
  return "/api/linear/file?u=" + encodeURIComponent(u);
}

export function slackImgSrc(u: string): string {
  return "/api/slack/file?u=" + encodeURIComponent(u);
}

/** One inline image: the proxied bytes, plus where a human goes to see the
 * original. */
export interface CardImage {
  src: string;
  /** Slack permalink / Linear upload — opens the real thing in a new tab */
  href: string;
  label?: string;
}

/** One inline video: the proxied stream, its poster frame, and where a human
 * goes to watch the original. */
export interface CardVideo {
  src: string;
  href: string;
  poster?: string;
  label?: string;
  size?: number;
}

/** What one message shared: previews first, then anything a browser can't draw. */
export interface MsgMedia {
  images: CardImage[];
  videos: CardVideo[];
  docs: MsgFile[];
}

/**
 * The designed version of an email, rendered whole. The HTML arrives already
 * stripped of scripts/forms/handlers by the Gmail adapter, but the SECURITY
 * BOUNDARY is this iframe's sandbox: no allow-scripts means nothing in the
 * body can ever execute, whatever the server-side pass missed.
 * allow-same-origin exists ONLY so the parent can measure the document's
 * height (scripts stay blocked — it grants nothing executable on its own),
 * and allow-popups(+escape) lets links open in a real new tab.
 *
 * Always on a white background: emails are designed against white, and a
 * transparent iframe in dark mode would not be readable.
 */
export function EmailHtml({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [h, setH] = useState(280);
  const measure = () => {
    try {
      const doc = ref.current?.contentDocument;
      const body = doc?.body;
      if (!body) return;
      // documentElement.scrollHeight counts the body's own margins; body
      // .scrollHeight does not, and would clip the last line.
      const px = Math.max(doc!.documentElement?.scrollHeight ?? 0, body.scrollHeight + 24);
      // A frame laid out inside a CLOSED <details> has no layout at all and
      // measures 0. Zero means "not visible yet", so keep the current height
      // and wait for the observer.
      if (px > 0) setH(Math.min(Math.max(px, 60), 20000));
    } catch {
      /* cross-origin surprises — keep the fallback height */
    }
  };
  /* Images decode late, web fonts swap, and a frame that was hidden at mount
   * gains its layout only when the panel opens — all of them change the height
   * after any fixed timer would have fired. A ResizeObserver on the frame's own
   * body catches every one of those, for as long as the card is on screen.
   * It is attached from onLoad (srcDoc parses asynchronously, so at mount there
   * is no body yet) and torn down with the frame. */
  const obs = useRef<ResizeObserver | null>(null);
  const watch = () => {
    measure();
    try {
      const body = ref.current?.contentDocument?.body;
      if (!body || typeof ResizeObserver === "undefined") return;
      obs.current?.disconnect();
      obs.current = new ResizeObserver(() => measure());
      obs.current.observe(body);
    } catch {
      /* no observer — the timers below still cover the common case */
    }
  };
  useEffect(() => {
    const timers = [200, 800, 2500].map((ms) => setTimeout(measure, ms));
    return () => {
      timers.forEach(clearTimeout);
      obs.current?.disconnect();
      obs.current = null;
    };
  }, [html]);
  const doc =
    '<!doctype html><html><head><meta charset="utf-8"><base target="_blank">' +
    "<style>body{margin:12px;background:#fff;color:#111;font:14px/1.45 -apple-system,'Segoe UI',Roboto,sans-serif;word-break:break-word}" +
    "img{max-width:100%;height:auto}table{max-width:100%}</style></head><body>" +
    html +
    "</body></html>";
  return (
    <iframe
      ref={ref}
      className="emailframe"
      title="Email content"
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={doc}
      style={{ height: h }}
      onLoad={watch}
    />
  );
}

/**
 * An inline preview that admits when it cannot load. Both proxies sit behind
 * source credentials that can lose a scope or expire, and a broken <img> paints
 * as an empty box, as if there were nothing to show. On error this collapses to
 * a chip that still opens the file where it lives.
 */
export function InlineImage({ img }: { img: CardImage }) {
  const [broken, setBroken] = useState(false);
  if (broken) {
    return (
      <a
        className="attachitem imgbroken"
        href={img.href}
        target="_blank"
        rel="noreferrer"
        title="Preview unavailable — opens the original"
      >
        <span className="attachicon">🖼</span>
        <span className="attachtitle">{img.label ?? "image"}</span>
      </a>
    );
  }
  return (
    <a href={img.href} target="_blank" rel="noreferrer">
      { }
      <img
        src={img.src}
        loading="lazy"
        alt={img.label ?? "shared image"}
        onError={() => setBroken(true)}
      />
    </a>
  );
}

/**
 * A clip a teammate shared, playing on the card itself.
 *
 * `preload="metadata"` and not `auto`: only the selected card is mounted, but
 * walking the queue would otherwise start downloading a video per card. With a
 * poster there is something to look at before the first byte of video moves.
 *
 * The failure path matters as much as the happy one — the proxy sits behind a
 * Slack token that can lose files:read, and a format Chrome refuses to decode
 * is a normal outcome for a phone recording. Both surface as `error`, and both
 * collapse to a chip that still opens the clip in Slack.
 */
export function InlineVideo({ v }: { v: CardVideo }) {
  const [broken, setBroken] = useState(false);
  if (broken) {
    return (
      <a
        className="attachitem imgbroken"
        href={v.href}
        target="_blank"
        rel="noreferrer"
        title="This one won't play here — opens in Slack"
      >
        <span className="attachicon">🎬</span>
        <span className="attachtitle">
          {v.label ?? "video"}
          {v.size ? <span className="attachmeta"> · {humanSize(v.size)}</span> : null}
        </span>
      </a>
    );
  }
  return (
    <div className="msgvid">
      { }
      <video
        src={v.src}
        {...(v.poster ? { poster: v.poster } : {})}
        controls
        preload="metadata"
        playsInline
        onError={() => setBroken(true)}
      />
      <a className="vidsrc" href={v.href} target="_blank" rel="noreferrer">
        {v.label ?? "video"} ↗
      </a>
    </div>
  );
}

export function humanSize(n?: number): string {
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
