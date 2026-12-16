import { expect, test } from "@playwright/test";
import { passGate } from "./helpers";

/* The phone build: an iPhone-sized viewport with touch. The list fills the
 * screen and a row opens its card full screen (← Inbox or the system Back
 * returns), and the action bar is thumb-sized: three decisions, no more. */

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});

const T0 = Date.now() - 60 * 60 * 1000;

function feed() {
  return {
    cards: [
      {
        id: "gmail:msg-1",
        source: "gmail",
        kind: "email",
        title: "Q3 events budget sign-off",
        fromName: "Dana",
        fromEmail: "dana@acme.example",
        ts: T0,
        snippet: "Can you confirm the Q3 events budget by Friday?",
        url: "https://mail.google.com/mail/u/0/#inbox/abc",
        sourceMeta: {},
        digest: {
          gist: "Dana needs the Q3 events budget confirmed",
          ask: "Confirm the Q3 events budget by Friday",
          context: "Finance is closing the quarter plan.",
        },
        band: "P1",
        score: 60,
        why: ["direct ask"],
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
      aiAvailable: true,
      ownerFirst: "Alex",
      sources: {},
      lastSyncTs: Date.now(),
      isOwner: true,
      mutes: {},
    },
  };
}

async function openMobileFeed(
  page: import("@playwright/test").Page,
  context: import("@playwright/test").BrowserContext,
) {
  await passGate(context);
  await page.route("**/api/feed*", (route) => route.fulfill({ json: feed() }));
  // a sent reply closes the card: Done is recorded, never against the real feed
  await page.route("**/api/decisions", (route) => route.fulfill({ json: { ok: true } }));
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  // the phone starts on the list; the first row opens its card
  await page.getByTestId("inbox-row").first().tap({ timeout: 20_000 });
  await page.locator(".bigcard").first().waitFor({ timeout: 20_000 });
}

test("action bar is a thumb-sized grid of three decisions", async ({
  page,
  context,
}) => {
  await openMobileFeed(page, context);
  const done = page.locator(".cfoot button", { hasText: "Done" });
  await expect(done).toBeVisible();
  await expect(page.locator(".cfoot button", { hasText: "Command" })).toHaveCount(0);
  const box = await done.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  // keycaps mean nothing to a thumb — none visible in the action bar
  // (Done / Not mine / Later render theirs hidden)
  await expect(page.locator(".cfoot .kbd")).toHaveCount(3); // rendered…
  for (const kbd of await page.locator(".cfoot .kbd").all()) {
    await expect(kbd).toBeHidden(); // …but display:none under (pointer: coarse)
  }
});

test("a big card (long brief + long thread) scrolls as one region and the action bar stays pinned", async ({
  page,
  context,
}) => {
  // .chead (headline/needs/brief) and .cfoot are both flex:none, so if only
  // .pbody scrolled, a long brief would squeeze it to almost nothing on a
  // phone. .bigcard itself must be the scroll container, and .cfoot must stay
  // pinned via position:sticky through the whole scroll, not just at rest.
  const longAsk =
    "Confirm the Q3 events budget and reconcile the discrepancy between the finance sheet and the venue and catering quotes before Friday's close, flagging any line item that looks off.";
  const longContext =
    "Finance is closing the quarter plan and needs the events line locked before the board deck goes out tomorrow morning, so this cannot slip past Friday without pushing the whole review.";
  const longThread = Array.from(
    { length: 30 },
    (_, i) => `Message ${i + 1}: filler content in the thread to overflow the scroll area. `.repeat(2),
  ).join("\n\n");

  await passGate(context);
  await page.route("**/api/feed*", (route) =>
    route.fulfill({
      json: {
        cards: [
          {
            id: "gmail:msg-1",
            source: "gmail",
            kind: "email",
            title: "Q3 events budget sign-off",
            fromName: "Dana",
            fromEmail: "dana@acme.example",
            ts: T0,
            snippet: "Long content",
            url: "https://mail.google.com/mail/u/0/#inbox/abc",
            sourceMeta: {},
            digest: {
              gist: "Dana needs the Q3 events budget confirmed",
              ask: longAsk,
              context: longContext,
            },
            thread: [{ from: "Dana", ts: T0, text: longThread }],
            band: "P1",
            score: 60,
            why: ["direct ask"],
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
          aiAvailable: true,
          ownerFirst: "Alex",
          sources: {},
          lastSyncTs: Date.now(),
          isOwner: true,
          mutes: {},
        },
      },
    }),
  );
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.getByTestId("inbox-row").first().tap({ timeout: 20_000 });
  await page.locator(".bigcard").first().waitFor({ timeout: 20_000 });

  const bigcard = page.locator(".bigcard").first();
  const overflow = await bigcard.evaluate((el) => el.scrollHeight > el.clientHeight + 4);
  expect(overflow).toBe(true);

  const cfootBefore = await page.locator(".cfoot").first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, position: getComputedStyle(el).position };
  });
  expect(cfootBefore.position).toBe("sticky");

  const box = (await bigcard.boundingBox())!;
  const client = await context.newCDPSession(page);
  const x = box.x + box.width / 2;
  const y1 = box.y + box.height * 0.7;
  const y2 = box.y + box.height * 0.2;
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: y1 }] });
  for (let i = 1; i <= 8; i++) {
    const y = y1 + (y2 - y1) * (i / 8);
    await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
    await page.waitForTimeout(16);
  }
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(200);

  const scrollTop = await bigcard.evaluate((el) => el.scrollTop);
  expect(scrollTop).toBeGreaterThan(50);

  // the action bar didn't scroll away with the content: it's still at the
  // same screen position, and Done is still tappable
  const cfootAfter = await page.locator(".cfoot").first().boundingBox();
  // sticky, not scrolled away — a few px of slack for sub-pixel rounding
  expect(Math.abs(cfootAfter!.y - cfootBefore.top)).toBeLessThan(10);
  await expect(page.locator(".cfoot button", { hasText: "Done" })).toBeVisible();
});

/* ---------- the phone inbox: list -> card -> back ---------- */

function twoCards() {
  const base = feed();
  const c0 = base.cards[0]!;
  return {
    ...base,
    cards: [
      { ...c0, id: "gmail:a", fromName: "Dana", digest: { ...c0.digest, gist: "Dana needs the budget" } },
      {
        ...c0,
        id: "linear:b",
        source: "linear",
        kind: "issue_watch",
        fromName: "Jordan",
        title: "Pricing page shipped",
        digest: { gist: "Jordan shipped the pricing page", ask: null, context: "", u: 0 },
        proposal: { bucket: "approve", action: { kind: "clear" }, rule: "nothing-pending:linear", title: "Jordan shipped the pricing page", why: "Nothing pending." },
      },
    ],
  };
}

async function openPhoneList(
  page: import("@playwright/test").Page,
  context: import("@playwright/test").BrowserContext,
) {
  const posts: string[] = [];
  await passGate(context);
  await page.route("**/api/feed*", (route) => route.fulfill({ json: twoCards() }));
  await page.route("**/api/sync", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/decisions", async (route) => {
    posts.push("decision");
    await route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/assist/review", async (route) => {
    posts.push("review");
    await route.fulfill({ json: { ok: true, did: "cleared" } });
  });
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.getByTestId("inbox-row").first().waitFor({ timeout: 20_000 });
  return { posts };
}

test("the list fills the phone; a row opens its card; ← Inbox and the system Back return", async ({ page, context }) => {
  await openPhoneList(page, context);
  // list only: no half-screen card under it
  await expect(page.locator(".ib-pane")).toBeHidden();
  const list = (await page.getByTestId("inbox").boundingBox())!;
  expect(list.height).toBeGreaterThan(600);

  await page.getByTestId("inbox-row").first().tap();
  await expect(page.getByTestId("inbox")).toBeHidden();
  await expect(page.locator(".bigcard")).toBeVisible();
  await expect(page.locator(".ib-pos")).toHaveText("1 of 2");
  // the card has the screen: well over half of it
  const card = (await page.locator(".bigcard").boundingBox())!;
  expect(card.height).toBeGreaterThan(450);

  await page.getByTestId("back-to-list").tap();
  await expect(page.getByTestId("inbox")).toBeVisible();
  await expect(page.locator(".bigcard")).toBeHidden();

  // the browser/Android Back does the same
  await page.getByTestId("inbox-row").nth(1).tap();
  await expect(page.locator(".ib-pos")).toHaveText("2 of 2");
  await page.goBack();
  await expect(page.getByTestId("inbox")).toBeVisible();
  // and Back from the list leaves the app's history alone (no stuck entries)
  expect(page.url()).toMatch(/\/$/);
});

test("deciding on a phone moves to the next card; the last one returns to the list", async ({ page, context }) => {
  const { posts } = await openPhoneList(page, context);
  await page.getByTestId("inbox-row").first().tap();
  await page.getByTestId("do-it").tap();
  // next card, still full screen
  await expect(page.locator(".bigcard .headline")).toContainText("Jordan shipped the pricing page");
  await expect(page.getByTestId("do-it")).toContainText("Close it");
  await page.getByTestId("do-it").tap();
  await expect(page.getByTestId("inbox")).toBeVisible();
  await expect(page.getByTestId("inbox-empty")).toBeVisible();
  expect(posts).toContain("decision");
  expect(posts).toContain("review");
});

test("the action bar is one row of three and no label is cut, even at 360px", async ({ page, context }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await openPhoneList(page, context);
  await page.getByTestId("inbox-row").first().tap();
  const foot = (await page.locator(".cfoot").boundingBox())!;
  expect(foot.height).toBeLessThan(90);
  // Done, No, Later
  await expect(page.locator(".cfoot button")).toHaveCount(3);
  for (const b of await page.locator(".cfoot button").all()) {
    const cut = await b.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(cut, await b.innerText()).toBe(false);
  }
});

test("no page scrolls sideways on a phone", async ({ page, context }) => {
  await openPhoneList(page, context);
  for (const path of ["/", "/assistant", "/connections", "/tuning", "/admin"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle").catch(() => {});
    const w = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    expect(w[0], path).toBeLessThanOrEqual(w[1]);
  }
});
