import { expect, test } from "@playwright/test";
import { passGate } from "./helpers";

/* The connections page must tell the truth about a failing lane: a stored
 * credential is not a working one, so a lane whose sweeps fail never wears a
 * green "Connected" dot. And a Save that the server rejects must show the
 * server's reason, not "HTTP 400". */

const FIELDS = { apiKey: { preview: "lin_…0000", origin: "saved" } };
const OK = { connected: true, fields: {} };

function connections() {
  return {
    sources: {
      gmail: OK,
      slack: OK,
      linear: {
        connected: true,
        fields: FIELDS,
        syncError: "Authentication required, not authenticated",
        syncErrorTs: Date.now() - 60_000,
        syncErrorKind: "credential",
        syncFailures: 1,
      },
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
      },
    },
  };
}

test("a failing lane shows red with the sweep's own error", async ({ page, context }) => {
  await passGate(context);
  await page.route("**/api/connections", (route) =>
    route.fulfill({ json: connections() }),
  );
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.goto("/connections");
  const fail = page.locator("text=Last sync failed");
  await expect(fail).toBeVisible();
  await expect(fail).toContainText("Authentication required");
});

test("a rejected save shows the server's reason, not HTTP 400", async ({ page, context }) => {
  await passGate(context);
  await page.route("**/api/connections", (route) =>
    route.fulfill({ json: connections() }),
  );
  await page.route("**/api/connections/linear", (route) =>
    route.fulfill({
      status: 400,
      json: { error: "That doesn't look like a Linear API key — they start with lin_api_. Copy it from Linear → Settings → API." },
    }),
  );
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.goto("/connections");
  // the Linear section's key input + its Save button
  const section = page.locator(".pagecard", { hasText: "Linear" }).first();
  await section.locator("input.conninput").first().fill("not-a-linear-key");
  await section.getByRole("button", { name: "Save", exact: true }).click();
  await expect(section.locator("text=doesn't look like a Linear API key")).toBeVisible();
});

/* A token granted before a scope was asked for keeps a green dot and a
 * working sweep, with one feature silently off. The page must name the gap,
 * what it breaks, and put the fix next to it. */
test("a Slack token missing scopes gets an amber notice naming them, next to Reconnect", async ({
  page,
  context,
}) => {
  await passGate(context);
  const data = connections();
  data.sources.slack = {
    ...OK,
    missingScopes: [
      { scope: "channels:read", breaks: "clearing channel cards you read in Slack" },
      { scope: "groups:read", breaks: "clearing private-channel cards you read in Slack" },
    ],
  } as typeof data.sources.slack;
  await page.route("**/api/connections", (route) => route.fulfill({ json: data }));
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.goto("/connections");

  const warn = page.getByTestId("syncwarn");
  await expect(warn).toBeVisible();
  await expect(warn).toContainText("channels:read");
  await expect(warn).toContainText("clearing channel cards you read in Slack");
  await expect(warn).toContainText("groups:read");
  // it is a warning, not a failure: no red "sync failed" line for Slack
  await expect(page.locator(".pagecard", { hasText: "Slack" }).getByText(/Last sync failed/)).toHaveCount(0);
  // and the fix is right there
  await expect(page.getByRole("button", { name: /Reconnect Slack/ })).toBeVisible();
});

/* A service that did not answer (a 503) is worded as exactly that, and never
 * as a key problem. */
test("a service that is not answering is not blamed on the key", async ({ page, context }) => {
  await passGate(context);
  const data = connections();
  data.sources.linear = {
    ...data.sources.linear,
    syncError:
      "GraphQL Error (Code: 503) - upstream connect error or disconnect/reset before headers. reset reason: connection timeout",
    syncErrorKind: "transient",
    syncFailures: 3,
  } as typeof data.sources.linear;
  await page.route("**/api/connections", (route) => route.fulfill({ json: data }));
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.goto("/connections");

  const fail = page.getByTestId("syncfail");
  await expect(fail).toBeVisible();
  await expect(fail).toHaveAttribute("data-kind", "transient");
  await expect(fail).toContainText("Not answering: 3 syncs in a row");
  await expect(fail).toContainText("not your key");
  await expect(fail).not.toContainText(/credential/i);
});
