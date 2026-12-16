/* ============================================================
 * The authenticated media proxy behind /api/linear/file and
 * /api/slack/file.
 *
 * uploads.linear.app and files.slack.com both refuse anonymous
 * requests, so an <img> or <video> tag cannot load a task
 * screenshot or a shared clip directly — the bytes come through
 * the owner's own session and the owner's own source credentials.
 *
 * Security-relevant, so both routes share one copy of the host
 * pin, the timeout, the media gate and the response headers:
 * hardening one hardens the other.
 * ============================================================ */

const REQUEST_TIMEOUT_MS = 20_000;

/** SVG is an image that executes script. Inline, same-origin, `nosniff`
 * does not help — so the gate that keeps a proxied HTML page from becoming
 * an XSS has to exclude SVG for the same reason. */
const BLOCKED_TYPES = /^image\/svg(\+xml)?/i;

/** Above this, a clip is not something to watch on a triage card — and every
 * byte is bandwidth paid twice, once from Slack and once to the browser. The
 * card falls back to a chip that opens it in Slack. */
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

export interface ProxyMediaOpts {
  /** the ONLY hostname this proxy will fetch from */
  host: string;
  /** ready-to-send Authorization header value */
  auth: string;
  /** what this route is allowed to hand back. Video is opt-in per route: it
   * makes the proxy a streaming endpoint with a real bandwidth cost. */
  allow?: "image" | "image+video";
  /** what a non-media answer from this host means, in words. Slack replies to
   * a token that may not read files with HTTP 200 and its sign-in PAGE, so
   * "not an image" is the shape of a permission problem, not a corrupt file. */
  notImageHint?: string;
  /** the browser's Range header, forwarded upstream. Without it a <video> can
   * only ever download the whole file to play a second of it, and Safari
   * refuses to play at all — it requires 206 support before it will start. */
  range?: string | null;
}

/** Total size of the resource, whether the answer was whole or partial. */
function totalBytes(res: Response): number | undefined {
  // "bytes 0-1048575/52428800" — the part after the slash is the whole file
  const whole = /\/(\d+)\s*$/.exec(res.headers.get("content-range") ?? "");
  if (whole) return Number(whole[1]);
  const len = res.headers.get("content-length");
  return len && /^\d+$/.test(len) ? Number(len) : undefined;
}

/**
 * Stream one image or video from `opts.host` after checking that the requested
 * URL really points there. Never a generic URL fetcher: an unpinned host would
 * turn the app's origin into an open proxy carrying the owner's cookies.
 */
export async function proxyMedia(rawUrl: string, opts: ProxyMediaOpts): Promise<Response> {
  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    return new Response("bad url", { status: 400 });
  }
  if (target.protocol !== "https:" || target.hostname !== opts.host) {
    return new Response(`only ${opts.host}`, { status: 400 });
  }

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      headers: {
        Authorization: opts.auth,
        ...(opts.range ? { Range: opts.range } : {}),
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return new Response("upstream unreachable", { status: 502 });
  }
  // 206 is the normal answer to a Range request, and `ok` is false for it
  const partial = upstream.status === 206;
  if ((!upstream.ok && !partial) || !upstream.body) {
    return new Response(`upstream ${upstream.status}`, { status: 502 });
  }

  const type = upstream.headers.get("content-type") ?? "application/octet-stream";
  const isImage = /^image\//i.test(type);
  const isVideo = /^video\//i.test(type);
  const allowed = isImage || (isVideo && opts.allow === "image+video");
  // a proxied HTML page under our origin would be an XSS
  if (!allowed || BLOCKED_TYPES.test(type)) {
    void upstream.body.cancel();
    return new Response(opts.notImageHint ?? "not an image", { status: 415 });
  }
  const size = totalBytes(upstream);
  if (isVideo && size && size > MAX_VIDEO_BYTES) {
    void upstream.body.cancel();
    return new Response("video too large to stream", { status: 413 });
  }

  const len = upstream.headers.get("content-length");
  const contentRange = upstream.headers.get("content-range");
  return new Response(upstream.body, {
    status: partial ? 206 : 200,
    headers: {
      "content-type": type,
      "cache-control": "private, max-age=3600",
      "content-disposition": "inline",
      "x-content-type-options": "nosniff",
      // seeking only works if the browser is told partial requests are on offer
      ...(isVideo || contentRange ? { "accept-ranges": "bytes" } : {}),
      ...(contentRange ? { "content-range": contentRange } : {}),
      ...(len ? { "content-length": len } : {}),
    },
  });
}
