import { expect, test } from "@playwright/test";
import { passGate } from "./helpers";

/* A failing source wears a banner: a lane that fails silently looks exactly
 * like a quiet day, and an error in a log line or a short toast is easy to
 * miss. */

function feed(
  sourceHealth?: Record<
    string,
    { error?: string; warning?: string; kind?: "credential" | "transient" | "unknown"; ts: number }
  >,
) {
  return {
    cards: [],
    meta: {
      freshHours: 24,
      snoozeHour: 8,
      pendingEnrichment: 0,
      aiAvailable: false,
      ownerFirst: "Alex",
      sources: { gmail: true, linear: true, slack: true },
      lastSyncTs: Date.now(),
      isOwner: true,
      mutes: {},
      ...(sourceHealth ? { sourceHealth } : {}),
    },
  };
}

test("a dead credential is a banner, not a log line", async ({ page, context }) => {
  await passGate(context);
  await page.route("**/api/feed*", (route) =>
    route.fulfill({
      json: feed({
        linear: {
          error: "Authentication required, not authenticated - You need to authenticate.",
          kind: "credential",
          ts: Date.now(),
        },
      }),
    }),
  );
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");

  const chip = page.locator(".syncchip-broken");
  await expect(chip).toBeVisible();
  await expect(chip).toContainText("linear");
  await expect(chip).toContainText("reconnect");
  // one click lands where the fix happens
  await expect(chip).toHaveAttribute("href", "/connections");
  // and the tooltip carries the actual error, so the cause is one hover away
  await expect(chip).toHaveAttribute("title", /Authentication required/);
});

test("healthy sources wear nothing", async ({ page, context }) => {
  await passGate(context);
  await page.route("**/api/feed*", (route) => route.fulfill({ json: feed() }));
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await expect(page.locator(".syncchip")).toBeVisible(); // the normal chip is there
  await expect(page.locator(".syncchip-broken")).toHaveCount(0);
});

/* The chip says what is wrong, not one word for everything: a service that
 * stopped answering is "not answering", a degraded feature points at
 * Connections, and only a dead key says "reconnect". */
test("an outage and a degraded feature are not called a reconnect", async ({ page, context }) => {
  await passGate(context);
  await page.route("**/api/feed*", (route) =>
    route.fulfill({
      json: feed({
        linear: {
          error: "GraphQL Error (Code: 503) - upstream connect error or disconnect/reset before headers",
          kind: "transient",
          ts: Date.now(),
        },
      }),
    }),
  );
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  const chip = page.locator(".syncchip-broken");
  await expect(chip).toContainText("linear — not answering");
  await expect(chip).not.toContainText("reconnect");

  // warning only (a missing Slack scope): the chip points at the page, no alarm word
  await page.route("**/api/feed*", (route) =>
    route.fulfill({
      json: feed({ slack: { warning: "Slack token predates channels:read", ts: Date.now() } }),
    }),
  );
  await page.reload();
  await expect(page.locator(".syncchip-broken")).toHaveCount(0);
  await expect(page.locator(".syncchip-warn")).toContainText("slack — see Connections");
});
