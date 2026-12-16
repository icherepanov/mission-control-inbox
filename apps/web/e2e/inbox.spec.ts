import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { passGate, pressPhysical } from "./helpers";

/* The assistant inbox. The contract: only what needs you is in Needs you;
 * everything the assistant has a plan for waits in I'll handle and goes with
 * one key (D, the same key as done); every verdict is recorded, with the
 * reason when it is a no; nothing reaches a real source (every route is
 * stubbed here). */

const T0 = Date.now() - 30 * 60_000;
let n = 0;
function card(over: Record<string, unknown>) {
  n++;
  return {
    id: `linear:c${n}`,
    source: "linear",
    kind: "issue_watch",
    title: `Issue ${n}`,
    fromName: "Dane Foley",
    ts: T0 - n * 60_000,
    snippet: "",
    url: "https://linear.app/x",
    sourceMeta: {},
    digest: { gist: `Something happened ${n}`, ask: null, context: "", action: "read", u: 0 },
    band: "P2",
    score: 10,
    why: [],
    fresh: true,
    state: "open",
    snoozedUntil: null,
    wokeFromWaiting: false,
    ...over,
  };
}
const clear = (rule = "nothing-pending:linear", title = "Jordan shipped the pricing page") => ({
  bucket: "approve",
  action: { kind: "clear" },
  rule,
  title,
  why: "The brief read it and found nothing pending.",
});

function feed(closed: ReadonlySet<string> = new Set()) {
  n = 0;
  const cards = [
      card({ id: "slack:ask", source: "slack", kind: "mention", fromName: "Helen Ward", band: "P1",
        digest: { gist: "Helen asked about the annual discount", ask: "Confirm the discount", context: "Long prose nobody reads.", action: "reply", u: 2, type: "reply",
          line: "Confirm the annual plan discount by Friday", facts: ["The renewal closes Friday", "Finance proposed 15% off"] },
        proposal: { bucket: "me", action: { kind: "reply" }, rule: "asked-reply", title: "Confirm the discount", why: "Someone asked you directly." } }),
      card({ id: "gmail:hire", source: "gmail", kind: "thread", band: "P1",
        digest: { gist: "Dane asked about the designer hire", ask: "Decide on the designer hire", context: "", action: "decide", u: 3, type: "decision" },
        proposal: { bucket: "me", action: { kind: "decide" }, rule: "asked-decide", title: "Decide on the designer hire", why: "A decision that is yours." } }),
      card({ id: "linear:pricing", digest: { gist: "Jordan shipped the pricing page", line: "Jordan shipped the pricing page", ask: null, context: "", action: "read", u: 0 }, proposal: clear() }),
      card({ id: "linear:sub", kind: "issue_triage", sourceMeta: { key: "GRO-12", parent: "GRO-11" },
        proposal: { bucket: "approve", action: { kind: "backlog" }, rule: "triage-subtask", title: "Move GRO-12 to Backlog", why: "It is a subtask of GRO-11." } }),
  ];
  return {
    // what was closed stays closed across refetches, like the real feed
    cards: cards.map((c) => (closed.has(c.id as string) ? { ...c, state: "done" } : c)),
    meta: {
      freshHours: 24, snoozeHour: 8, pendingEnrichment: 0, aiAvailable: false, ownerFirst: "Alex",
      sources: { linear: true, gmail: true, slack: true }, lastSyncTs: Date.now(), isOwner: true, mutes: {},
      autoClears: { email: 9, linear: 3, rules: 0, total: 12 },
      activity: { today: { email: 9, linear: 3, backlog: 0, rule: 0, total: 12 }, yesterday: 20 },
    },
  };
}

async function openInbox(page: Page, context: BrowserContext) {
  const reviews: { itemId: string; verdict: string; reason?: string | null; self?: boolean; shownRule?: string }[] = [];
  const decisions: { itemId: string; action: string }[] = [];
  await passGate(context);
  const closed = new Set<string>();
  await page.route("**/api/feed*", (route) => route.fulfill({ json: feed(closed) }));
  await page.route("**/api/sync", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/assist/review", async (route) => {
    const b = route.request().postDataJSON() as { itemId: string; verdict: string; reason?: string | null; self?: boolean; shown?: { rule: string } };
    reviews.push({ itemId: b.itemId, verdict: b.verdict, reason: b.reason ?? null, ...(b.self ? { self: true, shownRule: b.shown?.rule } : {}) });
    if (b.verdict === "accept") closed.add(b.itemId);
    await route.fulfill({ json: { ok: true, did: b.verdict === "accept" ? "cleared" : null } });
  });
  await page.route("**/api/decisions", async (route) => {
    const b = route.request().postDataJSON() as { itemId?: string; action?: string };
    decisions.push({ itemId: b.itemId ?? "", action: b.action ?? "" });
    if (b.action === "done" && b.itemId) closed.add(b.itemId);
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.getByTestId("inbox").waitFor({ timeout: 20_000 });
  return { reviews, decisions };
}

test("one list: Needs you first (Slack first), then I'll handle", async ({ page, context }) => {
  await openInbox(page, context);
  await expect(page.getByTestId("inbox-sec-me")).toContainText("Needs you 2");
  await expect(page.getByTestId("inbox-sec-approve")).toContainText("I'll handle 2");
  const rows = page.getByTestId("inbox-row");
  await expect(rows).toHaveCount(4);
  // the row says what the card is about (the brief's line), and no tag on
  // a card that is yours: the section says so
  await expect(rows.first()).toContainText("Confirm the annual plan discount by Friday"); // Slack before email
  await expect(rows.first().locator(".ib-chip")).toHaveCount(0);
  // and no plan line on your own card: nothing to explain until you say No
  await expect(page.getByTestId("card-actions").getByTestId("proposal")).toHaveCount(0);
  // section headers carry a count only, no key digits or instructions
  await expect(page.getByTestId("inbox-sec-me")).toHaveText("Needs you 2");
  // your own card: the one button is Done, and No is "Not mine"
  await expect(page.getByTestId("do-it")).toContainText("Done");
  await expect(page.getByTestId("say-no")).toContainText("Not mine");
  // a plan row is tagged only when the plan moves the ticket; closing is
  // what the section means
  await expect(page.getByTestId("inbox")).toContainText("→ Backlog");
  await expect(page.locator(".ib-chip", { hasText: /^Close$/ })).toHaveCount(0);
});

test("2 jumps to the plans; D carries the plan out and the verdict is recorded", async ({ page, context }) => {
  const { reviews } = await openInbox(page, context);
  await page.keyboard.press("Digit2");
  await expect(page.locator(".ib-row.cur")).toContainText("Jordan shipped the pricing page");
  await expect(page.getByTestId("proposal")).toContainText("found nothing pending");
  await expect(page.getByTestId("do-it")).toContainText("Close it");
  await page.keyboard.press("KeyD");
  await expect.poll(() => reviews).toEqual([{ itemId: "linear:pricing", verdict: "accept", reason: null }]);
  await expect(page.getByTestId("inbox-row")).toHaveCount(3);
  await expect(page.locator(".ib-row.cur")).toContainText("→ Backlog");
  await expect(page.getByTestId("do-it")).toContainText("Do it: Backlog");
  // how often the rule was agreed with is on the Assistant page, not here
  await expect(page.getByTestId("proposal-conf")).toHaveCount(0);
  // what the assistant did by itself today sits over the list, and links to the log
  await expect(page.getByTestId("inbox-activity")).toHaveText("Today I handled 12 for you · yesterday 20 ›");
});

test("the Do it button is the same as D", async ({ page, context }) => {
  const { reviews } = await openInbox(page, context);
  await page.keyboard.press("Digit2");
  await page.getByTestId("do-it").click();
  await expect.poll(() => reviews).toEqual([{ itemId: "linear:pricing", verdict: "accept", reason: null }]);
});

for (const layout of ["en", "ru"] as const) {
  test(`X then a digit says why not — Needs me moves it to Needs you (${layout})`, async ({ page, context }) => {
    const { reviews } = await openInbox(page, context);
    await page.keyboard.press("Digit2");
    if (layout === "en") await page.keyboard.press("KeyX");
    else await pressPhysical(page, "KeyX", "ч");
    await expect(page.getByTestId("proposal-reasons")).toContainText("Needs me");
    await page.keyboard.press("Digit3"); // 3 · Needs me
    await expect.poll(() => reviews).toEqual([{ itemId: "linear:pricing", verdict: "reject", reason: "Needs me" }]);
    await expect(page.getByTestId("inbox-sec-me")).toContainText("Needs you 3");
    await expect(page.getByTestId("inbox-sec-approve")).toContainText("I'll handle 1");
  });
}

/* The wait must use the snooze hour the feed brought, not the default of 9
 * the first render starts with. This feed says 8. */
test("X then Not now parks it until tomorrow at the person's snooze hour", async ({ page, context }) => {
  await openInbox(page, context);
  const waits: { wakeAt?: number }[] = [];
  await page.route("**/api/decisions", async (route) => {
    const b = route.request().postDataJSON() as { action?: string; meta?: { wakeAt?: number } };
    if (b.action === "wait") waits.push({ wakeAt: b.meta?.wakeAt });
    await route.fulfill({ json: { ok: true } });
  });
  await page.keyboard.press("Digit2");
  await page.keyboard.press("KeyX");
  await expect(page.getByTestId("proposal-reasons")).toContainText("Not now");
  await page.keyboard.press("Digit4"); // 4 · Not now
  await expect.poll(() => waits.length).toBe(1);
  const wake = new Date(waits[0].wakeAt!);
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  expect([wake.getDate(), wake.getHours(), wake.getMinutes()]).toEqual([tomorrow.getDate(), 8, 0]);
});

/* The card reads as the line, then the facts that decide it: no prose context
 * and no "Needs you" line repeating the headline. */
test("a card shows its line and the facts that decide it, nothing repeated", async ({ page, context }) => {
  await openInbox(page, context);
  const card = page.locator(".bigcard");
  await expect(card.locator(".headline")).toHaveText("Confirm the annual plan discount by Friday");
  await expect(page.getByTestId("card-facts").locator("li")).toHaveText(["The renewal closes Friday", "Finance proposed 15% off"]);
  await expect(card).not.toContainText("Needs you:");
  await expect(card).not.toContainText("Long prose nobody reads.");
});

/* Someone opens a plan's ticket, fixes it their own way and comes back. The
 * card knows they went there: D closes it as handled by them, the server
 * learns from the ticket itself, and nothing is asked. */
test("after G on a plan, D closes it as handled there and asks for nothing", async ({ page, context }) => {
  // the source opens in a new tab; keep it off the real Linear
  await context.route("https://linear.app/**", (r) => r.fulfill({ body: "<html></html>", contentType: "text/html" }));
  const { reviews } = await openInbox(page, context);
  await page.keyboard.press("Digit2");
  const popup = page.waitForEvent("popup");
  await page.keyboard.press("KeyG");
  await (await popup).close();
  await expect(page.getByTestId("proposal-handled-there")).toContainText("Handled it there?");
  await expect(page.getByTestId("do-it")).toContainText("Done");
  await page.keyboard.press("KeyD");
  await expect.poll(() => reviews).toEqual([{ itemId: "linear:pricing", verdict: "accept", reason: null, self: true, shownRule: "nothing-pending:linear" }]);
});

test("the No button opens the same reasons as X", async ({ page, context }) => {
  await openInbox(page, context);
  await page.keyboard.press("Digit2");
  await page.getByTestId("say-no").click();
  await expect(page.getByTestId("proposal-reasons")).toContainText("Wrong owner");
});

test("Esc closes the reason picker without recording anything", async ({ page, context }) => {
  const { reviews } = await openInbox(page, context);
  await page.keyboard.press("Digit2");
  await page.keyboard.press("KeyX");
  await expect(page.getByTestId("proposal-reasons")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("proposal-reasons")).toHaveCount(0);
  expect(reviews).toEqual([]);
});

test("D on your own ask is done, and counts as the bucket being right", async ({ page, context }) => {
  const { reviews, decisions } = await openInbox(page, context);
  await page.keyboard.press("KeyD");
  await expect.poll(() => reviews.map((r) => `${r.itemId}:${r.verdict}`)).toEqual(["slack:ask:accept"]);
  await expect.poll(() => decisions.map((d) => d.action)).toContain("done");
});

test("A walks from Needs you straight into I'll handle", async ({ page, context }) => {
  await openInbox(page, context);
  await page.keyboard.press("KeyA");
  await page.keyboard.press("KeyA");
  await expect(page.locator(".ib-row.cur")).toContainText("Jordan shipped the pricing page");
});

test("Shift+D does every plan in I'll handle, and nothing in Needs you", async ({ page, context }) => {
  const { reviews } = await openInbox(page, context);
  await expect(page.getByTestId("do-all")).toContainText("Do all 2");
  await page.keyboard.press("Shift+KeyD");
  await expect
    .poll(() => reviews.map((r) => `${r.itemId}:${r.verdict}`).sort())
    .toEqual(["linear:pricing:accept", "linear:sub:accept"]);
  await expect(page.getByTestId("inbox-row")).toHaveCount(2);
  // an empty section shows no count; its empty line says so
  await expect(page.getByTestId("inbox-sec-approve")).toHaveText(/^I'll handle\s*$/);
  await expect(page.getByTestId("inbox")).toContainText("Nothing waiting on your OK.");
});

test("3 unfolds Closed today; a closed row shows Undo and D does nothing to it", async ({ page, context }) => {
  const { reviews } = await openInbox(page, context);
  await page.keyboard.press("Digit2");
  await page.keyboard.press("KeyD");
  await expect.poll(() => reviews.length).toBe(1);
  await page.keyboard.press("Digit3");
  await expect(page.getByTestId("inbox-sec-handled")).toContainText("Closed today 1");
  await page.getByTestId("inbox-row").filter({ hasText: "Jordan shipped the pricing page" }).click();
  await expect(page.getByTestId("handled-pane")).toContainText("Undo");
  await page.keyboard.press("KeyD");
  await page.waitForTimeout(300);
  expect(reviews.length).toBe(1);
});

