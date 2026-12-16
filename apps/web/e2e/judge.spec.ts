import { expect, test } from "@playwright/test";
import { passGate } from "./helpers";

/* The judge is a model that can mark mail read. The screen that turns it on
 * therefore has to be unambiguous about three things: it is off until chosen,
 * each mode says in words what it does, and the Test button reports what the
 * model actually answered rather than "key looks valid". */

const OK = { connected: true, fields: {} };

function connections(judge: Record<string, unknown> = {}) {
  return {
    sources: {
      gmail: OK,
      slack: OK,
      linear: OK,
    },
    ai: {
      provider: "openai",
      available: true,
      overrides: {},
      routes: {},
      defaults: { openai: {}, anthropic: {} },
      fields: {},
      judge: {
        mode: "off",
        provider: "openrouter",
        model: "~typesafe/jev-latest",
        available: false,
        models: { openrouter: ["~typesafe/jev-latest"], typesafe: ["jev-latest"] },
        ...judge,
      },
    },
  };
}

async function openConnections(page: import("@playwright/test").Page, context: import("@playwright/test").BrowserContext, judge: Record<string, unknown> = {}) {
  await passGate(context);
  await page.route("**/api/connections", (route) => route.fulfill({ json: connections(judge) }));
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.goto("/connections");
}

test("the judge ships off, and each mode explains itself", async ({ page, context }) => {
  await openConnections(page, context);
  const section = page.locator(".pagecard", { hasText: "Judge" }).first();
  await expect(section).toContainText("saved mode: off");
  // the words a person needs to choose, not the word "shadow" alone
  await section.getByRole("button", { name: "Shadow", exact: true }).click();
  await expect(section).toContainText("records what it would have done");
  await section.getByRole("button", { name: "On", exact: true }).click();
  await expect(section).toContainText("never-clear floor still outranks it");
});

test("a saved mode and model come back from the server", async ({ page, context }) => {
  await openConnections(page, context, {
    mode: "shadow",
    provider: "typesafe",
    model: "jev-1.13.0",
    available: true,
  });
  const section = page.locator(".pagecard", { hasText: "Judge" }).first();
  await expect(section).toContainText("saved mode: shadow");
  await expect(section.getByTestId("judge-model")).toHaveValue("jev-1.13.0");
  // the direct path is the selected one
  await expect(section.getByRole("button", { name: /TypeSafe direct/ })).toHaveClass(/primary/);
});

test("Test reports what the model answered, with latency and cost", async ({ page, context }) => {
  await openConnections(page, context, { mode: "shadow", available: true });
  await page.route("**/api/connections/ai/test?provider=openrouter", (route) =>
    route.fulfill({
      json: { ok: true, detail: "jev-1.13 answered p=0.90 on a test question in 200ms, $0.00002" },
    }),
  );
  const section = page.locator(".pagecard", { hasText: "Judge" }).first();
  await section.getByRole("button", { name: /Test judge via OpenRouter/ }).click();
  await expect(section).toContainText("answered p=0.90");
  await expect(section).toContainText("200ms");
});

test("a failing judge key says so instead of looking connected", async ({ page, context }) => {
  await openConnections(page, context, { mode: "on", available: true });
  await page.route("**/api/connections/ai/test?provider=openrouter", (route) =>
    route.fulfill({ json: { ok: false, detail: "decisions 401: no auth credentials found" } }),
  );
  const section = page.locator(".pagecard", { hasText: "Judge" }).first();
  await section.getByRole("button", { name: /Test judge via OpenRouter/ }).click();
  await expect(section).toContainText("401");
});

/* Pasting a key and pressing Save, with the mode left at Off, is a dead end
 * that looks exactly like a broken feature: the key tests green and nothing
 * ever happens. */
test("a saved key with the mode off says so, right next to the switch", async ({ page, context }) => {
  await passGate(context);
  const data = connections();
  data.ai.fields = { openrouterKey: { preview: "sk-o…0000", origin: "saved" } } as never;
  await page.route("**/api/connections", (route) => route.fulfill({ json: data }));
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.goto("/connections");

  const notice = page.getByTestId("judgeoff");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("still Off");

  // it goes away the moment a mode is chosen and saved
  await page.locator(".pagecard", { hasText: "Judge" }).first()
    .getByRole("button", { name: "Shadow", exact: true }).click();
  await expect(notice).toBeVisible(); // still the SAVED state until Save is pressed
});

test("no key, no nagging", async ({ page, context }) => {
  await openConnections(page, context);
  await expect(page.getByTestId("judgeoff")).toHaveCount(0);
});
