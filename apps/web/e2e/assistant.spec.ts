import { expect, test } from "@playwright/test";
import { passGate } from "./helpers";

/* The Assistant page: the week in numbers and the rules with their
 * agreement. Read-only here. */
test("the Assistant page shows the week and the rules, reachable from the footer", async ({ page, context }) => {
  await passGate(context);
  await page.route("**/api/sync", (r) => r.fulfill({ json: { ok: true } }));
  await page.route("**/api/decisions", (r) => r.fulfill({ json: { ok: true } }));
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.getByTestId("inbox-activity").click();
  await page.waitForURL("**/assistant");
  await expect(page.getByTestId("assistant-week")).toContainText("handled without you");
  await expect(page.getByTestId("assistant-week")).toContainText("closed by itself");
  // either the rule table (reviews exist) or the first-run hint
  await expect(page.getByTestId("assistant-rules").or(page.getByTestId("assistant-empty"))).toBeVisible();
});
