import { expect, test } from "@playwright/test";
import { passGate } from "./helpers";

/* Images shared in a Slack conversation, previewed on the card.
 *
 * Two things are pinned here. First, a preview that cannot load says so: with a
 * Slack token that lacks files:read, files.slack.com answers with its HTML
 * sign-in page, the proxy refuses it, and a broken <img> paints as a 0x0 box.
 * Second, a preview sits under the message that shared it, even when that
 * message is outside the visible tail: in a strip at the bottom of the card it
 * would read as if the person in the last visible message had posted it.
 *
 * The fixture below is a channel thread of seven messages, with the viewer's own
 * message (fourth of seven, outside the last-three tail) carrying both files.
 */

const THUMB_A = "https://files.slack.com/files-tmb/T1-F1-abc/shot_a_800.png";
const THUMB_B = "https://files.slack.com/files-tmb/T1-F2-def/shot_b_480.png";
const LINK_A = "https://acme.slack.com/files/U1/F1/shot_a.heic";
const LINK_B = "https://acme.slack.com/files/U1/F2/shot_b.heic";

/** 1x1 PNG — the smallest thing the proxy can legitimately return */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);

const T0 = 1785500000000;
const min = (n: number) => T0 + n * 60_000;

function websiteFeed() {
  return {
    cards: [
      {
        id: "slack:C1|1785500000.000100",
        source: "slack",
        kind: "mention",
        title: "website",
        fromName: "Dane Foley",
        channel: "website",
        ts: min(20),
        firstTs: T0,
        snippet: "dane: @me should the docs search live in the header or on its own page?",
        transcript: [
          { from: "Dane Foley", ts: min(0), text: "@me should the docs search live in the header or on its own page?" },
          { from: "Theo Park", ts: min(4), text: "The header gets crowded on a laptop." },
          { from: "Dane Foley", ts: min(6), text: "i like that it is one click away from anywhere" },
          {
            from: "Alex Montgomery",
            me: true,
            ts: min(14),
            text:
              "Just tried both in the prototype. Same words, same results, same speed. " +
              "I don't think we need a separate page. [file: shot_a.heic] [file: shot_b.heic]",
            files: [
              { name: "shot_a.heic", url: LINK_A, thumbUrl: THUMB_A, mimetype: "image/heic", size: 800_000 },
              { name: "shot_b.heic", url: LINK_B, thumbUrl: THUMB_B, mimetype: "image/heic", size: 150_000 },
            ],
          },
          { from: "Dane Foley", ts: min(16), text: "ok, then let's keep it simple with one box" },
          { from: "Theo Park", ts: min(18), text: "agreed on one search box" },
          { from: "Alex Montgomery", me: true, ts: min(20), text: "Send me the pages people search for most." },
        ],
        url: LINK_A,
        sourceMeta: { channel: "website", filesV: 2, count: 7 },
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
  await page.route("**/api/feed*", (route) => route.fulfill({ json: websiteFeed() }));
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
}

test("a shared screenshot previews under the message that shared it", async ({ page, context }) => {
  await page.route("**/api/slack/file*", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: PNG }),
  );
  await openFeed(page, context);

  // the message that carried the files is on screen even though it sits outside
  // the last-three tail, and it is the viewer's own
  const sharer = page.locator(".chat .msg", { has: page.locator(".msgmedia") });
  await expect(sharer).toHaveCount(1);
  await expect(sharer.locator(".h b")).toHaveText("Me");

  // both previews render inside that message, painted, not 0x0
  const imgs = sharer.locator(".msgmedia img");
  await expect(imgs).toHaveCount(2);
  for (const i of [0, 1]) {
    await expect
      .poll(() => imgs.nth(i).evaluate((el: HTMLImageElement) => el.naturalWidth))
      .toBeGreaterThan(0);
  }
  // each links to Slack, so a click lands where the file lives
  await expect(sharer.locator(".msgmedia a").first()).toHaveAttribute("href", LINK_A);

  // no anonymous strip at the bottom, and no "[file: …]" left in the text
  await expect(page.locator(".cardimgs")).toHaveCount(0);
  await expect(sharer.locator(".b")).not.toContainText("[file:");

  await page.locator(".bigcard").screenshot({ path: "e2e-artifacts/slack-shared-images.png" });
});

test("a preview the proxy cannot fetch becomes a chip, not an empty box", async ({
  page,
  context,
}) => {
  // 415 is what the proxy answers when Slack hands it a sign-in page
  await page.route("**/api/slack/file*", (route) =>
    route.fulfill({ status: 415, contentType: "text/plain", body: "reconnect Slack" }),
  );
  await openFeed(page, context);

  const chips = page.locator(".msgmedia .imgbroken");
  await expect(chips).toHaveCount(2);
  await expect(chips.first()).toContainText("shot_a.heic");
  await expect(chips.first()).toHaveAttribute("href", LINK_A);
  await expect(page.locator(".msgmedia img")).toHaveCount(0);
});

test("files on a message behind “Show earlier” still reach the card", async ({ page, context }) => {
  await page.route("**/api/slack/file*", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: PNG }),
  );
  // Enough later messages ALSO sharing files that the preview cap (6) pushes the
  // viewer's message off screen: four more sharers plus the three-message tail is
  // eight, so the two oldest sharers get trimmed.
  await page.route("**/api/feed*", async (route) => {
    const feed = websiteFeed();
    const card = feed.cards[0]!;
    const sharers = Array.from({ length: 4 }, (_, i) => ({
      from: "Dane Foley",
      ts: min(30 + i),
      text: `later share ${i}`,
      files: [
        {
          name: `later_${i}.png`,
          url: `https://acme.slack.com/files/U9/L${i}/later_${i}.png`,
          thumbUrl: `https://files.slack.com/files-tmb/T1-L${i}-zzz/later_${i}_480.png`,
          mimetype: "image/png",
          size: 1_000 + i,
        },
      ],
    }));
    const tail = Array.from({ length: 3 }, (_, i) => ({
      from: "Dane Foley",
      ts: min(40 + i),
      text: `filler ${i}`,
    }));
    card.transcript = [...card.transcript, ...sharers, ...tail];
    card.ts = min(42);
    await route.fulfill({ json: feed });
  });
  await passGate(context);
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");

  // the trimmed sharers' images are not lost: with no bubble on screen to own
  // them they fall back to the card-level strip
  await expect(page.locator(".cardimgs img")).toHaveCount(3);
  // and expanding the discussion moves every one of them back under its author
  // (newest first, so the viewer's message is the lowest sharer)
  await page.getByRole("button", { name: /Show \d+ earlier/ }).click();
  const sharer = page.locator(".chat .msg", { has: page.locator(".msgmedia") }).last();
  await expect(sharer.locator(".h b")).toHaveText("Me");
  await expect(sharer.locator(".msgmedia img")).toHaveCount(2);
  await expect(page.locator(".cardimgs")).toHaveCount(0);
});

/* The newest message leads and earlier ones sit below it, the same order as a
 * Linear task's activity: oldest-first would leave the newest at the bottom of
 * a long thread. */
test("a conversation reads newest first, with earlier messages below", async ({ page, context }) => {
  await page.route("**/api/slack/file*", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: PNG }),
  );
  await openFeed(page, context);
  const msgs = page.locator(".chat .msg");
  await expect(msgs.first()).toContainText("Send me the pages people search for most.");
  await expect(msgs.nth(1)).toContainText("agreed on one search box");
  await page.getByRole("button", { name: /Show \d+ earlier/ }).click();
  await expect(msgs.last()).toContainText("should the docs search live in the header");
});
