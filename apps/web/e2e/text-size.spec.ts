import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { passGate, pressPhysical } from "./helpers";

/* Text size: A− / A+ in the account menu (and Shift+A / Shift+E) scale the
 * root font size from 70% to 200%. Every font size is in rem, so the text
 * grows while the layout reflows: nothing may scroll sideways or be cut. */

const T0 = Date.now() - 3_600_000;
function feed() {
  return {
    cards: [
      {
        id: "gmail:a",
        source: "gmail",
        kind: "thread",
        title: "Q3 budget",
        fromName: "Dana",
        ts: T0,
        snippet: "Can you confirm the Q3 events budget by Friday?",
        url: "https://mail.google.com/x",
        sourceMeta: {},
        digest: { gist: "Dana needs the Q3 budget confirmed", ask: "Confirm the Q3 budget by Friday", context: "Finance closes the quarter.", u: 2, type: "reply" },
        proposal: { bucket: "me", action: { kind: "reply" }, rule: "asked-reply", title: "Confirm the Q3 budget by Friday", why: "Someone asked you directly." },
        band: "P1",
        score: 60,
        why: [],
        fresh: true,
        state: "open",
        snoozedUntil: null,
        wokeFromWaiting: false,
      },
    ],
    meta: { freshHours: 24, snoozeHour: 8, pendingEnrichment: 0, aiAvailable: false, ownerFirst: "Alex", sources: { gmail: true }, lastSyncTs: Date.now(), isOwner: true, mutes: {} },
  };
}

async function open(page: Page, context: BrowserContext) {
  await passGate(context);
  await page.route("**/api/feed*", (r) => r.fulfill({ json: feed() }));
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.getByTestId("inbox-row").first().waitFor({ timeout: 20_000 });
}
const rootPx = (page: Page) => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));

test("A+ and A− in the account menu change the text and it stays after a reload", async ({ page, context }) => {
  await open(page, context);
  expect(await rootPx(page)).toBe(16);
  await page.getByRole("button", { name: "Account and settings" }).click();
  await expect(page.getByTestId("text-size")).toHaveText("100%");
  await page.getByTestId("text-larger").click();
  await page.getByTestId("text-larger").click();
  await expect(page.getByTestId("text-size")).toHaveText("120%");
  expect(await rootPx(page)).toBeCloseTo(19.2, 1);
  // the headline actually got bigger, not just the variable
  const h = await page.locator(".bigcard .headline").evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(h).toBeGreaterThan(20);
  await page.reload();
  await page.getByTestId("inbox-row").first().waitFor();
  expect(await rootPx(page)).toBeCloseTo(19.2, 1);
  // the percentage resets to 100%
  await page.getByRole("button", { name: "Account and settings" }).click();
  await page.getByTestId("text-size").click();
  expect(await rootPx(page)).toBe(16);
});

test("the range stops at 70% and 200%", async ({ page, context }) => {
  await open(page, context);
  await page.getByRole("button", { name: "Account and settings" }).click();
  for (let i = 0; i < 12; i++) if (await page.getByTestId("text-larger").isEnabled()) await page.getByTestId("text-larger").click();
  await expect(page.getByTestId("text-size")).toHaveText("200%");
  await expect(page.getByTestId("text-larger")).toBeDisabled();
  for (let i = 0; i < 14; i++) if (await page.getByTestId("text-smaller").isEnabled()) await page.getByTestId("text-smaller").click();
  await expect(page.getByTestId("text-size")).toHaveText("70%");
  await expect(page.getByTestId("text-smaller")).toBeDisabled();
});

for (const layout of ["en", "ru"] as const) {
  test(`Shift+E / Shift+A change the text size (${layout})`, async ({ page, context }) => {
    await open(page, context);
    if (layout === "en") await page.keyboard.press("Shift+KeyE");
    else await pressPhysical(page, "KeyE", "У", { shiftKey: true });
    await expect(page.locator("#toast")).toContainText("Text 110%");
    expect(await rootPx(page)).toBeCloseTo(17.6, 1);
    if (layout === "en") await page.keyboard.press("Shift+KeyA");
    else await pressPhysical(page, "KeyA", "Ф", { shiftKey: true });
    expect(await rootPx(page)).toBe(16);
  });
}

for (const [name, viewport, scale] of [
  ["phone at 200%", { width: 390, height: 844 }, "2"],
  ["narrow phone at 200%", { width: 360, height: 740 }, "2"],
  ["desktop at 200%", { width: 1280, height: 800 }, "2"],
  ["phone at 70%", { width: 390, height: 844 }, "0.7"],
] as const) {
  test(`nothing scrolls sideways or gets cut: ${name}`, async ({ page, context }) => {
    await page.setViewportSize(viewport);
    await context.addInitScript((s) => localStorage.setItem("mc_text_scale", s), scale);
    await open(page, context);
    await page.getByTestId("inbox-row").first().click();
    await page.locator(".bigcard").waitFor();
    const r = await page.evaluate(() => ({
      sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      cut: [...document.querySelectorAll(".cfoot button, .ib-row, .pm-avatar")]
        .filter((el) => (el as HTMLElement).offsetParent && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 2 && getComputedStyle(el).overflowY !== "visible"))
        .map((el) => (el as HTMLElement).innerText.slice(0, 30)),
    }));
    expect(r.sideways).toBeLessThanOrEqual(0);
    expect(r.cut).toEqual([]);
  });
}
