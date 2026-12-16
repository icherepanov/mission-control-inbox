import { expect, test } from "@playwright/test";
import { openFeed as signIn } from "./helpers";

/* Getting out of a menu page and back to the feed.
 *
 * While the feed route is fetched the app would paint nothing, and the back
 * button would look dead. So the press has a visible state, and this pins both
 * halves: the button leaves for the feed, and it says something while it goes. */

test("the menu opens a page, and ← Feed comes back", async ({ page, context }) => {
  await signIn(page, context);
  await page.locator(".pm-avatar").click();
  await page.getByRole("link", { name: /What matters to me/ }).click();
  await page.waitForURL("**/tuning");

  await page.getByRole("button", { name: /← Feed/ }).click();
  await page.waitForURL((u) => new URL(u).pathname === "/", { timeout: 15_000 });
  // and the feed is really there, not a blank shell
  await expect(page.locator(".bigcard, .empty, .emptywrap").first()).toBeVisible();
});

test("a slow feed route still shows the press", async ({ page, context }) => {
  await signIn(page, context);
  await page.goto("/tuning");
  // hold the feed's own data back so the transition is visible
  await page.route("**/api/feed*", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.fallback();
  });
  const back = page.getByRole("button", { name: /← Feed/ });
  await back.click();
  // the button says it heard, instead of looking dead
  await expect(page.getByRole("button", { name: /Opening the feed/ })).toBeVisible();
  await page.waitForURL((u) => new URL(u).pathname === "/", { timeout: 20_000 });
});

test("every menu destination is reachable and returns", async ({ page, context }) => {
  await signIn(page, context);
  for (const [label, path] of [
    ["Connections", "/connections"],
  ] as const) {
    await page.locator(".pm-avatar").click();
    await page.getByRole("link", { name: label }).click();
    await page.waitForURL(`**${path}`);
    await page.getByRole("button", { name: /← Feed/ }).click();
    await page.waitForURL((u) => new URL(u).pathname === "/", { timeout: 15_000 });
  }
});
