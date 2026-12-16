import { expect, test } from "@playwright/test";
import { passGate } from "./helpers";

/* What the assistant did by itself is on the list (one line), on the All
 * clear screen (what, in words) and on every row of Closed today (who closed
 * it). */
const T0 = Date.now() - 30 * 60_000;
const done = (id: string, source: string, closedBy: string, title: string) => ({
  id, source, kind: "thread", title, fromName: "x", ts: T0, snippet: "", url: "https://x", sourceMeta: {},
  digest: { gist: title, ask: null, context: "", action: "read", u: 0, line: title, facts: [] },
  band: "P2", score: 1, why: [], fresh: true, state: "done", snoozedUntil: null, wokeFromWaiting: false, closedBy,
});
const FEED = {
  cards: [
    done("gmail:a", "gmail", "assistant", "Vercel receipt"),
    done("slack:b", "slack", "source", "Helen's thread"),
    done("linear:c", "linear", "you", "GRO-1 shipped"),
  ],
  meta: {
    freshHours: 24, snoozeHour: 9, pendingEnrichment: 0, aiAvailable: true, ownerFirst: "Alex", sources: {}, lastSyncTs: Date.now(),
    isOwner: true, mutes: {},
    activity: { today: { email: 12, linear: 9, backlog: 2, rule: 0, total: 23 }, yesterday: 41 },
  },
};

test("All clear says what the assistant did, and Closed today says who closed each card", async ({ page, context }) => {
  await passGate(context);
  await page.route("**/api/feed*", (r) => r.fulfill({ json: FEED }));
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await expect(page.getByTestId("inbox-activity")).toHaveText("Today I handled 23 for you · yesterday 41 ›");
  await expect(page.getByTestId("empty-activity")).toContainText(
    "Today I cleared 12 emails and 9 Linear notifications, moved 2 tickets to Backlog.",
  );
  await expect(page.getByTestId("empty-activity").getByRole("link")).toHaveAttribute("href", "/assistant");
  await page.keyboard.press("Digit3");
  const rows = page.getByTestId("inbox-row");
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: "Vercel receipt" })).toContainText("I did it");
  await expect(rows.filter({ hasText: "Helen's thread" })).toContainText("In Slack");
  await expect(rows.filter({ hasText: "GRO-1 shipped" })).toContainText("You");
});

test("the Assistant page lists what it did, with a way to say it was wrong", async ({ page, context }) => {
  await passGate(context);
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.goto("/assistant");
  await expect(page.getByTestId("did-for-you")).toContainText("What I did for you");
  await expect(page.getByTestId("did-for-you")).toContainText("Today ·");
  await expect(page.getByTestId("did-for-you")).toContainText("Yesterday ·");
});

/* The server renders in its own time zone (UTC on Vercel), the browser in the
 * person's. Times rendered on the server would make React re-render the whole
 * Assistant page on load, which puts <html> back to the light theme. */
test.describe("in a time zone other than the server's, in dark mode", () => {
  test.use({ timezoneId: "Asia/Tokyo", colorScheme: "dark" });

  test("the Assistant page stays dark and loads without a hydration error", async ({ page, context }) => {
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error" && /hydrat|did not match|didn't match/i.test(m.text())) errors.push(m.text());
    });
    page.on("pageerror", (e) => {
      if (/hydrat|#418|#423/i.test(e.message)) errors.push(e.message);
    });
    await passGate(context);
    await page.goto("/login");
    await page.getByRole("button", { name: /Dev login/ }).click();
    await page.waitForURL("**/");
    await page.goto("/assistant");
    await expect(page.getByTestId("did-for-you")).toContainText("Today ·");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    expect(errors).toEqual([]);
  });
});
