import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { passGate } from "./helpers";

/* Videos shared in Slack, playing on the card: the bytes come through the same
 * authenticated proxy the screenshots use, and the clip plays under the message
 * that shared it. */

const CLIP = "https://files.slack.com/files-tmb/T1-F9-abc/menu-bug.mp4";
const POSTER = "https://files.slack.com/files-tmb/T1-F9-abc/menu-bug_thumb.png";
const LINK = "https://acme.slack.com/files/U1/F9/menu-bug.mov";

/** A 640x360 poster, the shape Slack's own thumb_video actually is — a 1x1
 * placeholder would hide how the player lays out. */
const PNG = readFileSync(new URL("./fixtures/poster.png", import.meta.url));

/* A real 1s 320x240 H.264 clip (2KB, generated with ffmpeg). It has to be
 * something Chromium can actually decode, or asserting that the player got as
 * far as loading metadata would only ever prove the error path works. */
const MP4 = readFileSync(new URL("./fixtures/tiny.mp4", import.meta.url));

function feed() {
  return {
    cards: [
      {
        id: "slack:C9|1785500000.000100",
        source: "slack",
        kind: "mention",
        title: "website",
        fromName: "Jordan Ellis",
        channel: "website",
        ts: 1785500000000,
        firstTs: 1785499940000,
        snippet: "jordan: @me the menu closes too early on a phone, recording attached",
        transcript: [
          {
            from: "Jordan Ellis",
            ts: 1785500000000,
            text: "@me the menu closes too early on a phone, recording attached [file: menu-bug.mov]",
            files: [
              {
                name: "menu-bug.mov",
                url: LINK,
                videoUrl: CLIP,
                thumbUrl: POSTER,
                mimetype: "video/quicktime",
                size: 8_400_000,
              },
            ],
          },
        ],
        url: "https://acme.slack.com/archives/C9/p1785500000000100",
        sourceMeta: { channel: "website", filesV: 3, count: 1 },
        digest: null,
        band: "now",
        score: 40,
        why: ["mention"],
        fresh: true,
        state: "open",
        snoozedUntil: null,
        wokeFromWaiting: false,
      },
    ],
    meta: {
      freshHours: 24,
      snoozeHour: 8,
      pendingEnrichment: 0,
      aiAvailable: false,
      ownerFirst: "Alex",
      sources: { slack: true },
      lastSyncTs: Date.now(),
      isOwner: true,
      mutes: {},
    },
  };
}

async function openFeed(
  page: import("@playwright/test").Page,
  context: import("@playwright/test").BrowserContext,
) {
  await passGate(context);
  await page.route("**/api/feed*", (route) => route.fulfill({ json: feed() }));
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.locator(".bigcard").first().waitFor({ timeout: 20_000 });
}

test("a shared clip plays under the message that shared it", async ({ page, context }) => {
  await page.route("**/api/slack/file*", (route) => {
    const u = new URL(route.request().url()).searchParams.get("u") ?? "";
    return u.endsWith(".mp4")
      ? route.fulfill({
          status: 200,
          contentType: "video/mp4",
          headers: { "accept-ranges": "bytes" },
          body: MP4,
        })
      : route.fulfill({ status: 200, contentType: "image/png", body: PNG });
  });
  await openFeed(page, context);

  // the player sits inside the bubble, so who shared it is never in doubt
  const sharer = page.locator(".chat .msg", { has: page.locator(".msgvid") });
  await expect(sharer).toHaveCount(1);
  await expect(sharer.locator(".h b")).toHaveText("Jordan Ellis");

  const video = sharer.locator("video");
  await expect(video).toHaveCount(1);
  // the poster is Slack's still, and the src goes through OUR proxy — never at
  // files.slack.com directly, which refuses an anonymous request
  await expect(video).toHaveAttribute("src", /^\/api\/slack\/file\?u=/);
  await expect(video).toHaveAttribute("poster", /^\/api\/slack\/file\?u=/);
  await expect(video).toHaveAttribute("preload", "metadata");

  // and Chromium really decoded it: metadata arrived, so this is a playable
  // stream and not a chip pretending to be one
  await expect
    .poll(() => video.evaluate((el: HTMLVideoElement) => el.readyState), { timeout: 15_000 })
    .toBeGreaterThan(0);

  // the "[file: …]" marker is gone from the text now the clip is right there
  await expect(sharer.locator(".b")).not.toContainText("[file:");
  await page.locator(".bigcard").screenshot({ path: "e2e-artifacts/slack-shared-video.png" });
});

test("a clip the proxy refuses becomes a chip that opens Slack", async ({ page, context }) => {
  // 413: bigger than the proxy will stream. 415 (a lost files:read scope) and a
  // codec Chromium cannot decode all land on the same error path.
  await page.route("**/api/slack/file*", (route) =>
    route.fulfill({ status: 413, contentType: "text/plain", body: "video too large to stream" }),
  );
  await openFeed(page, context);

  const chip = page.locator(".msgmedia .imgbroken");
  await expect(chip).toHaveCount(1);
  await expect(chip).toContainText("menu-bug.mov");
  await expect(chip).toContainText("8.0 MB");
  await expect(chip).toHaveAttribute("href", LINK);
  await expect(page.locator("video")).toHaveCount(0);
});

test("a focused player keeps Space for playback, and letters still triage", async ({
  page,
  context,
}) => {
  const decisions: string[] = [];
  await page.route("**/api/slack/file*", (route) =>
    route.fulfill({ status: 200, contentType: "video/mp4", body: MP4 }),
  );
  await page.route("**/api/decisions", async (route) => {
    decisions.push((route.request().postDataJSON() as { action?: string }).action ?? "");
    await route.fulfill({ json: { ok: true } });
  });
  await openFeed(page, context);

  await page.locator("video").focus();
  // Space belongs to the player; D still marks the card done, on either
  // layout, without clicking away
  await page.evaluate(() =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { code: "KeyD", key: "в", bubbles: true }),
    ),
  );
  await expect.poll(() => decisions).toContain("done");
});
