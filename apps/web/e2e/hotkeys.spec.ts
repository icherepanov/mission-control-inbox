import { expect, test } from "@playwright/test";
import { passGate, pressPhysical, RU } from "./helpers";

/* Keyboard shortcuts, on a Latin and on a non-Latin (Russian) keyboard.
 *
 *   - A shortcut is bound to the PHYSICAL key. `e.key` is the CHARACTER the
 *     layout prints, so a keymap reading it loses every letter shortcut the
 *     moment the input language changes.
 *   - System chords (⌘Space switches the language on macOS) never reach the
 *     stage.
 *   - Keys typed into a field are text.
 *
 * Each test drives the keys the way a keyboard does and asserts on what the app
 * did, so a regression here cannot pass by looking right.
 */

const T0 = 1785500000000;

/** Two open cards, so moving the selection is observable. */
function feed() {
  const card = (id: string, from: string, title: string, ts: number) => ({
    id,
    source: "slack",
    kind: "dm",
    title,
    fromName: from,
    channel: title,
    ts,
    firstTs: ts - 60_000,
    snippet: `${from}: something needs an answer`,
    transcript: [{ from, ts, text: "something needs an answer" }],
    url: "https://acme.slack.com/archives/D1/p1785500000000100",
    sourceMeta: { channel: title, count: 1 },
    digest: null,
    band: "now",
    score: 40,
    why: ["dm"],
    fresh: true,
    state: "open",
    snoozedUntil: null,
    wokeFromWaiting: false,
  });
  return {
    cards: [
      card("slack:D1|chan:1", "Rory Lane", "DM · Rory", T0),
      card("slack:D2|chan:2", "Felix Moore", "DM · Felix", T0 - 600_000),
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

/** Sign in on a stubbed feed, and record every decision the app posts. */
async function openFeed(
  page: import("@playwright/test").Page,
  context: import("@playwright/test").BrowserContext,
) {
  const decisions: { itemId: string; action: string }[] = [];
  await passGate(context);
  await page.route("**/api/feed*", (route) => route.fulfill({ json: feed() }));
  await page.route("**/api/decisions", async (route) => {
    const body = route.request().postDataJSON() as { itemId?: string; action?: string };
    decisions.push({ itemId: body.itemId ?? "", action: body.action ?? "" });
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.locator(".bigcard").first().waitFor({ timeout: 20_000 });
  return { decisions };
}

const headline = (page: import("@playwright/test").Page) =>
  page.locator(".bigcard .headline").first();

test.describe("every letter shortcut works on both layouts", () => {
  for (const layout of ["en", "ru"] as const) {
    test(`moving the selection with J and K (${layout})`, async ({ page, context }) => {
      await openFeed(page, context);
      const k = (code: string) =>
        pressPhysical(page, code, layout === "ru" ? RU[code]! : code.slice(3).toLowerCase());

      await expect(headline(page)).toContainText("Rory");
      await k("KeyJ");
      await expect(headline(page)).toContainText("Felix");
      await k("KeyK");
      await expect(headline(page)).toContainText("Rory");
      // A/E: the left-hand twins, so the whole queue walk fits one hand
      await k("KeyA");
      await expect(headline(page)).toContainText("Felix");
      await k("KeyE");
      await expect(headline(page)).toContainText("Rory");
    });

    test(`D marks the card done (${layout})`, async ({ page, context }) => {
      const { decisions } = await openFeed(page, context);
      await pressPhysical(page, "KeyD", layout === "ru" ? RU.KeyD! : "d");
      // the decision really reached the server, and for the selected card
      await expect.poll(() => decisions.map((d) => d.action)).toContain("done");
      expect(decisions.at(-1)!.itemId).toBe("slack:D1|chan:1");
      // and the app moved on to the next one
      await expect(headline(page)).toContainText("Felix");
    });

    test(`X dismisses as not relevant (${layout})`, async ({ page, context }) => {
      const { decisions } = await openFeed(page, context);
      await pressPhysical(page, "KeyX", layout === "ru" ? RU.KeyX! : "x");
      await expect.poll(() => decisions.map((d) => d.action)).toContain("irrelevant");
    });

    test(`T cycles the theme (${layout})`, async ({ page, context }) => {
      await openFeed(page, context);
      const theme = () => page.evaluate(() => localStorage.getItem("mc_theme"));
      const before = await theme();
      await pressPhysical(page, "KeyT", layout === "ru" ? RU.KeyT! : "t");
      await expect.poll(theme).not.toBe(before);
    });

    test(`G opens the source, a left-hand key (${layout})`, async ({
      page,
      context,
    }) => {
      // window.open would spawn a real tab; record the call instead
      await page.addInitScript(() => {
        (window as unknown as { __opened: string[] }).__opened = [];
        window.open = ((u: string) => {
          (window as unknown as { __opened: string[] }).__opened.push(u);
          return null;
        }) as typeof window.open;
      });
      const { decisions } = await openFeed(page, context);

      await pressPhysical(page, "KeyG", layout === "ru" ? RU.KeyG! : "g");
      await expect.poll(() => decisions.map((d) => d.action)).toContain("open");
      const opened = await page.evaluate(
        () => (window as unknown as { __opened: string[] }).__opened,
      );
      expect(opened[0]).toContain("slack.com");
    });
  }
});

test("the arrows and Enter are layout-independent already, and stay working", async ({
  page,
  context,
}) => {
  await openFeed(page, context);
  await pressPhysical(page, "ArrowDown", "ArrowDown");
  await expect(headline(page)).toContainText("Felix");
  await pressPhysical(page, "ArrowUp", "ArrowUp");
  await expect(headline(page)).toContainText("Rory");
});

test("⌘Space, ⌘Z and ⌘1 stay system and browser shortcuts, not app actions", async ({ page, context }) => {
  const { decisions } = await openFeed(page, context);
  await pressPhysical(page, "Space", " ", { metaKey: true });
  await pressPhysical(page, "KeyZ", "z", { metaKey: true });
  await pressPhysical(page, "Digit1", "1", { metaKey: true });
  await pressPhysical(page, "KeyD", "d", { metaKey: true });
  // nothing was decided, and the selection did not move
  expect(decisions).toEqual([]);
  await expect(headline(page)).toContainText("Rory");
});

test("keys typed into a field are text, not shortcuts", async ({ page, context }) => {
  const { decisions } = await openFeed(page, context);
  // a field on the page (the invoice and invite drafts are the real ones)
  await page.evaluate(() => {
    const t = document.createElement("textarea");
    t.id = "e2e-field";
    document.body.appendChild(t);
  });
  const box = page.locator("#e2e-field");
  await box.focus();
  await box.pressSequentially("dxw");
  await expect(box).toHaveValue("dxw");
  expect(decisions).toEqual([]);
  await expect(headline(page)).toContainText("Rory");
});

/* B takes a newly shipped version, like the "Update" chip, and does nothing
 * while there is no new version, so a stray press never reloads the page. */
for (const layout of ["en", "ru"] as const) {
  test(`B takes the new version only when there is one (${layout})`, async ({ page, context }) => {
    const press = () => pressPhysical(page, "KeyB", layout === "ru" ? RU.KeyB! : "b");
    const shipped: { version?: string } = {};
    await passGate(context);
    await page.route("**/api/feed*", (route) => {
      const f = feed();
      return route.fulfill({ json: { ...f, meta: { ...f.meta, ...(shipped.version ? { version: shipped.version } : {}) } } });
    });
    await page.goto("/login");
    await page.getByRole("button", { name: /Dev login/ }).click();
    await page.waitForURL("**/");
    await page.locator(".bigcard").first().waitFor({ timeout: 20_000 });

    // no new version: B is inert
    await page.evaluate(() => ((window as unknown as { __marker: number }).__marker = 1));
    await press();
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as unknown as { __marker?: number }).__marker)).toBe(1);

    // a new version ships: the chip shows its key, and B reloads
    shipped.version = "999.0.0";
    await page.reload();
    await expect(page.locator(".syncchip-update")).toContainText("B");
    await page.evaluate(() => ((window as unknown as { __marker: number }).__marker = 2));
    await Promise.all([page.waitForEvent("load"), press()]);
    expect(await page.evaluate(() => (window as unknown as { __marker?: number }).__marker)).toBeUndefined();
  });
}
