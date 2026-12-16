import { expect, test } from "@playwright/test";
import { passGate } from "./helpers";

/* E2E smoke: login → a card renders → the keyboard walk works →
 * done/undo round-trips → the header reports freshness.
 *
 * Requires a migrated + seeded database and ALLOW_DEV_LOGIN=true. Run it with
 *   pnpm --filter @mission-control/web e2e
 * (E2E_NO_SERVER=1 reuses a dev server you already have running).
 */

/* A FIXTURE feed, always. The local database can hold real data behind real
 * tokens, and Done writes back to the source: pressing D on whatever card is on
 * top would mark a real conversation read. Nothing here may reach a real
 * source, so the feed and every write route are stubbed. */
const T0 = Date.now() - 10 * 60_000;
const fixture = (id: string, gist: string, i: number) => ({
  id,
  source: "linear",
  kind: "issue_watch",
  title: gist,
  fromName: "Dane Foley",
  ts: T0 - i * 60_000,
  snippet: gist,
  url: "https://linear.app/x",
  sourceMeta: {},
  digest: { gist, ask: null, context: "", action: "read", u: 1 },
  band: "P1",
  score: 30 - i,
  why: [],
  fresh: true,
  state: "open",
  snoozedUntil: null,
  wokeFromWaiting: false,
});

test("login → feed → keyboard walk → done → undo", async ({ page, context }) => {
  // the deployment sits behind a password wall (middleware + SITE_GATE_TOKEN);
  // a fresh browser context has to pass it before /login renders at all
  await passGate(context);
  await context.addInitScript(() => localStorage.setItem("mc_view", "focus"));
  await page.route("**/api/feed*", (route) =>
    route.fulfill({
      json: {
        cards: [
          fixture("linear:smoke-1", "Smoke card one", 1),
          fixture("linear:smoke-2", "Smoke card two", 2),
          fixture("linear:smoke-3", "Smoke card three", 3),
        ],
        meta: {
          freshHours: 24, snoozeHour: 8, pendingEnrichment: 0, aiAvailable: false, ownerFirst: "Alex",
          sources: { linear: true }, lastSyncTs: Date.now(), isOwner: true, mutes: {},
        },
      },
    }),
  );
  // every write the walk makes stays in the browser
  for (const path of ["**/api/decisions", "**/api/sync", "**/api/events"]) {
    await page.route(path, (route) => route.fulfill({ json: { ok: true } }));
  }
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");

  // one card at a time, with a headline and the action row under it
  const card = page.locator(".bigcard");
  await expect(card).toBeVisible();
  await expect(page.locator(".headline").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /^Done/ })).toBeVisible();

  // the header tells you how fresh the data is (green when just swept). The
  // same class also dresses the "reconnect" and "update" chips, which may or
  // may not be present depending on this database's sync health — pick the
  // freshness chip specifically.
  await expect(page.locator(".syncchip:not(.syncchip-broken):not(.syncchip-update)")).toBeVisible();

  // j moves forward, k comes back to the same card
  const first = (await page.locator(".headline").first().textContent()) ?? "";
  await page.keyboard.press("j");
  await expect(page.locator(".headline").first()).not.toHaveText(first);
  await page.keyboard.press("k");
  await expect(page.locator(".headline").first()).toHaveText(first);

  // Enter opens the collapsed detail, Escape-free toggle closes it again
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");

  // D marks done and advances (no toast: the card leaving is the answer);
  // Z undoes it and says so
  await page.keyboard.press("d");
  await expect(page.locator(".headline").first()).not.toHaveText(first);
  await page.keyboard.press("z");
  await expect(page.locator("#toast")).toContainText(/Restored|Undone/i);

  // W parks the card until tomorrow; the Wait button opens the wake-time menu
  await page.keyboard.press("w");
  await expect(page.locator("#toast")).toContainText(/Wait|tomorrow/i);

  // a parked card is simply gone until it wakes: there is no Waiting list
  await expect(page.getByRole("button", { name: /Waiting/ })).toHaveCount(0);
  // three fixture cards, one parked: two left in Needs you
  await expect(page.getByTestId("inbox-row")).toHaveCount(2);
});
