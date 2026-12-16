import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_VIDEO_BYTES, proxyMedia } from "@/lib/file-proxy";

/* ============================================================
 * The authenticated media proxy.
 *
 * Security-relevant: it fetches with the owner's source credentials and serves
 * the bytes back under the app's own origin. The host pin is what keeps it from
 * being an open proxy, and the content-type gate is what keeps a proxied HTML
 * page from becoming an XSS.
 *
 * The browser tests stub this route out entirely, so without these the Range
 * forwarding, the size ceiling and both gates are unverified.
 * ============================================================ */

const AUTH = "Bearer xoxp-fake";
const SLACK = { host: "files.slack.com", auth: AUTH } as const;
const IMG = "https://files.slack.com/files-tmb/T1-F1/shot_720.png";
const CLIP = "https://files.slack.com/files-tmb/T1-F9/clip.mp4";

/** Stand in for the upstream host. Records what it was asked for. */
function upstream(
  res: { status?: number; headers?: Record<string, string>; body?: string } | Error,
) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>),
    );
    calls.push({ url: String(input), headers });
    if (res instanceof Error) throw res;
    return new Response(res.body ?? "bytes", {
      status: res.status ?? 200,
      headers: res.headers ?? { "content-type": "image/png" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls };
}

afterEach(() => vi.unstubAllGlobals());

describe("host pinning", () => {
  it("refuses a URL on any other host, without fetching it", async () => {
    const { calls } = upstream({});
    for (const bad of [
      "https://evil.example.com/x.png",
      "https://files.slack.com.evil.example.com/x.png",
      "http://files.slack.com/x.png", // plain http
    ]) {
      const res = await proxyMedia(bad, SLACK);
      expect(res.status).toBe(400);
    }
    // the point: an unpinned host would make our origin an open proxy
    expect(calls).toEqual([]);
  });

  it("refuses a malformed URL", async () => {
    upstream({});
    expect((await proxyMedia("not a url", SLACK)).status).toBe(400);
    expect((await proxyMedia("", SLACK)).status).toBe(400);
  });

  it("sends the credentials to the pinned host only", async () => {
    const { calls } = upstream({});
    await proxyMedia(IMG, SLACK);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers.Authorization).toBe(AUTH);
  });
});

describe("what may come back", () => {
  it("serves an image", async () => {
    upstream({ headers: { "content-type": "image/png" } });
    const res = await proxyMedia(IMG, SLACK);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toBe("inline");
  });

  it("refuses SVG — an image that executes script", async () => {
    upstream({ headers: { "content-type": "image/svg+xml" } });
    expect((await proxyMedia(IMG, SLACK)).status).toBe(415);
  });

  it("refuses HTML, which is how a lost files:read scope arrives", async () => {
    // Slack answers a token that cannot read files with HTTP 200 and its
    // sign-in PAGE, so this is a permission problem wearing a success code
    upstream({ status: 200, headers: { "content-type": "text/html" } });
    const res = await proxyMedia(IMG, { ...SLACK, notImageHint: "reconnect Slack" });
    expect(res.status).toBe(415);
    expect(await res.text()).toBe("reconnect Slack");
  });

  it("refuses video unless the route opted in", async () => {
    upstream({ headers: { "content-type": "video/mp4" } });
    // the Linear route: images only
    expect((await proxyMedia(CLIP, SLACK)).status).toBe(415);
    expect((await proxyMedia(CLIP, { ...SLACK, allow: "image+video" })).status).toBe(200);
  });

  it("reports an unreachable or erroring upstream as 502", async () => {
    upstream(new Error("ECONNRESET"));
    expect((await proxyMedia(IMG, SLACK)).status).toBe(502);
    upstream({ status: 404 });
    expect((await proxyMedia(IMG, SLACK)).status).toBe(502);
  });
});

describe("video streaming", () => {
  const video = { ...SLACK, allow: "image+video" } as const;

  it("forwards the browser's Range and answers 206", async () => {
    // Safari will not start a video at all until the server proves it honours
    // byte ranges; without this, seeking downloads the whole file
    const { calls } = upstream({
      status: 206,
      headers: {
        "content-type": "video/mp4",
        "content-range": "bytes 0-1048575/8400000",
        "content-length": "1048576",
      },
    });
    const res = await proxyMedia(CLIP, { ...video, range: "bytes=0-1048575" });
    expect(calls[0]!.headers.Range).toBe("bytes=0-1048575");
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 0-1048575/8400000");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-length")).toBe("1048576");
  });

  it("advertises range support even on a whole-file answer", async () => {
    upstream({ headers: { "content-type": "video/mp4", "content-length": "2042" } });
    const res = await proxyMedia(CLIP, video);
    expect(res.status).toBe(200);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
  });

  it("sends no Range upstream when the browser asked for none", async () => {
    const { calls } = upstream({ headers: { "content-type": "video/mp4" } });
    await proxyMedia(CLIP, { ...video, range: null });
    expect(calls[0]!.headers.Range).toBeUndefined();
  });

  it("refuses a clip too large to be worth streaming", async () => {
    upstream({
      headers: {
        "content-type": "video/mp4",
        "content-length": String(MAX_VIDEO_BYTES + 1),
      },
    });
    expect((await proxyMedia(CLIP, video)).status).toBe(413);
  });

  it("reads the real size out of content-range, not the chunk length", async () => {
    // a 1MB first chunk of a 1GB file must still be refused
    upstream({
      status: 206,
      headers: {
        "content-type": "video/mp4",
        "content-range": `bytes 0-1048575/${MAX_VIDEO_BYTES * 5}`,
        "content-length": "1048576",
      },
    });
    expect((await proxyMedia(CLIP, { ...video, range: "bytes=0-" })).status).toBe(413);
  });

  it("passes a clip just under the ceiling", async () => {
    upstream({
      headers: { "content-type": "video/mp4", "content-length": String(MAX_VIDEO_BYTES - 1) },
    });
    expect((await proxyMedia(CLIP, video)).status).toBe(200);
  });

  it("leaves images alone — the ceiling is a video-bandwidth guard", async () => {
    upstream({
      headers: { "content-type": "image/png", "content-length": String(MAX_VIDEO_BYTES + 1) },
    });
    expect((await proxyMedia(IMG, video)).status).toBe(200);
  });
});
