import { expect, test } from "@playwright/test";
import { passGate } from "./helpers";

/* Routing a triage card: every route carries a deadline, an oversized task says
 * it should be split first, and a card can CANCEL the issue, with a reason that
 * lands as a comment, instead of only Done / Not relevant, neither of which
 * touches the issue itself. */

const T0 = 1785500000000;

function feed() {
  return {
    cards: [
      {
        id: "linear:issue-1",
        source: "linear",
        kind: "issue_triage",
        title: "GRO-42 · Find out why welcome emails bounce",
        fromName: "Rory Lane",
        ts: T0,
        snippet: "Are the bounces a typo at signup or a blocked sender address?",
        url: "https://linear.app/acme/issue/GRO-42",
        sourceMeta: { key: "GRO-42", statusType: "triage", status: "Triage", team: "Growth" },
        digest: null,
        band: "P1",
        score: 50,
        why: ["needs routing"],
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
      sources: { linear: true },
      lastSyncTs: Date.now(),
      isOwner: true,
      mutes: {},
    },
  };
}

const SUGGESTION = {
  assignee: "Jordan",
  assigneeId: "u-r",
  assigneeEmail: "jordan@acme.example",
  status: "Todo",
  stateId: "st-todo",
  stateName: "Todo",
  stateType: "unstarted",
  priority: "High",
  priorityValue: 2,
  dueDate: "2026-08-07",
  oversized: true,
  project: null,
  projectId: null,
  projectName: null,
  team: null,
  teamId: null,
  teamName: null,
  currentTeam: "Growth",
  why: "owns the email and signup tickets; two data sources to join, more than a week",
};

async function openFeed(
  page: import("@playwright/test").Page,
  context: import("@playwright/test").BrowserContext,
) {
  const cancels: { itemId: string; reason: string }[] = [];
  await passGate(context);
  await page.route("**/api/feed*", (route) => route.fulfill({ json: feed() }));
  await page.route("**/api/linear/route-suggest", (route) =>
    route.fulfill({ json: { suggestion: SUGGESTION } }),
  );
  await page.route("**/api/linear/cancel", async (route) => {
    const b = route.request().postDataJSON() as { itemId?: string; reason?: string };
    cancels.push({ itemId: b.itemId ?? "", reason: b.reason ?? "" });
    await route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/decisions", (route) => route.fulfill({ json: { ok: true } }));
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.locator(".bigcard").first().waitFor({ timeout: 20_000 });
  return { cancels };
}

test("the route proposal carries a deadline, and an oversized task says split it", async ({
  page,
  context,
}) => {
  await openFeed(page, context);
  const chip = page.locator(".routechip");
  await expect(chip).toBeVisible();
  await expect(chip).toContainText("due 2026-08-07");
  await expect(chip.locator(".routechip-split")).toContainText(/worth splitting/i);
  // the issue's own status is on the card header: no trip to Linear to
  // learn whether the task behind a notification is still open
  await expect(page.locator(".stchip")).toHaveText("Triage");
});

test("a closed issue's card says so at a glance", async ({ page, context }) => {
  await passGate(context);
  const done = feed();
  done.cards[0].sourceMeta = {
    key: "GRO-42",
    statusType: "completed",
    status: "Done",
    team: "Growth",
  };
  await page.route("**/api/feed*", (route) => route.fulfill({ json: done }));
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.locator(".bigcard").first().waitFor({ timeout: 20_000 });
  const st = page.locator(".stchip");
  await expect(st).toHaveText("✓ Done");
  await expect(st).toHaveClass(/st-completed/);
});
