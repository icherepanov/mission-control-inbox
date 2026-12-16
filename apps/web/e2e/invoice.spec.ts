import { expect, test } from "@playwright/test";
import { passGate } from "./helpers";

/* Invoices, answered on the card.
 *
 * Two halves. The policy half (never auto-read) is covered by unit tests in
 * packages/core/test/policy.test.ts. This is the other half: the decision is
 * answerable where it lands, with the exact wording visible, and NOTHING
 * leaves the mailbox until a button is pressed.
 */

const T0 = 1785500000000;

/** An invoice from a design studio, as the feed serves it. */
function feed(over: Record<string, unknown> = {}) {
  return {
    cards: [
      {
        id: "gmail:thread-invoice-1",
        source: "gmail",
        kind: "thread",
        title: "Invoice 2041 for May | Harbor Works",
        fromName: "Harbor Works Billing",
        fromEmail: "billing@harborworks.example",
        ts: T0,
        snippet: "The final illustrations and the invoice are attached. Please approve the invoice. 12 illustrations",
        thread: [
          {
            from: "Harbor Works Billing",
            ts: T0,
            text: "The final illustrations and the invoice are attached. Please approve the invoice.",
          },
        ],
        url: "https://mail.google.com/mail/?authuser=alex%40acme.example#all/thread-invoice-1",
        invoiceAsk: true,
        sourceMeta: {},
        digest: null,
        band: "P1",
        score: 40,
        why: ["human email", "invoice to approve"],
        fresh: true,
        state: "open",
        snoozedUntil: null,
        wokeFromWaiting: false,
        ...over,
      },
    ],
    meta: {
      freshHours: 24,
      snoozeHour: 8,
      pendingEnrichment: 0,
      aiAvailable: false,
      ownerFirst: "Alex",
      sources: { gmail: true },
      lastSyncTs: Date.now(),
      isOwner: true,
      mutes: {},
    },
  };
}

/** Sign in on a stubbed feed and record every reply the app tries to send. */
async function openFeed(
  page: import("@playwright/test").Page,
  context: import("@playwright/test").BrowserContext,
  opts: { card?: Record<string, unknown>; sendStatus?: number } = {},
) {
  const sends: { itemId: string; body: string }[] = [];
  await passGate(context);
  await page.route("**/api/feed*", (route) => route.fulfill({ json: feed(opts.card ?? {}) }));
  await page.route("**/api/gmail/recipients*", (route) =>
    route.fulfill({ json: { to: "Dana <dana@acme.example>", cc: ["helen@acme.example"] } }),
  );
  await page.route("**/api/gmail/send", async (route) => {
    const b = route.request().postDataJSON() as { itemId?: string; body?: string };
    sends.push({ itemId: b.itemId ?? "", body: b.body ?? "" });
    const status = opts.sendStatus ?? 200;
    await route.fulfill(
      status === 200
        ? { json: { ok: true, to: "billing@harborworks.example" } }
        : { status, json: { error: "Gmail needs to be reconnected to grant send permission" } },
    );
  });
  await page.route("**/api/decisions", (route) => route.fulfill({ json: { ok: true } }));
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.locator(".bigcard").first().waitFor({ timeout: 20_000 });
  return { sends };
}

test("an invoice card offers the reply, and sends nothing on its own", async ({ page, context }) => {
  const { sends } = await openFeed(page, context);

  const panel = page.locator(".invoicesec");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("This invoice is waiting on you");
  // each button carries the literal words that will go out: a reply whose text
  // was never shown is not a reply anyone authorised
  await expect(page.getByRole("button", { name: /Reply “Approved\.”/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Holding this for now/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /break this down/ })).toBeVisible();
  await expect(panel).toContainText("Nothing goes out until you press one");

  // rendering the card sent nothing
  expect(sends).toEqual([]);
  await page.locator(".bigcard").screenshot({ path: "e2e-artifacts/invoice-card.png" });
});

test("one tap replies “Approved.” into the thread and closes the card", async ({ page, context }) => {
  const { sends } = await openFeed(page, context);
  await page.getByRole("button", { name: /Reply “Approved\.”/ }).click();

  await expect.poll(() => sends.map((s) => s.body)).toContain("Approved.");
  expect(sends).toHaveLength(1);
  expect(sends[0]!.itemId).toBe("gmail:thread-invoice-1");
  // it says where the reply went
  await expect(page.locator("#toast.show")).toContainText("billing@harborworks.example");
  // and approving IS handling it: the card completes and leaves the feed, the
  // same implicit-done as saving a routing or answering an invite
  await expect(page.locator(".invoicesec")).toHaveCount(0);
});

test("holding it replies but leaves the invoice open", async ({ page, context }) => {
  const { sends } = await openFeed(page, context);
  await page.getByRole("button", { name: /Holding this for now/ }).click();

  await expect.poll(() => sends.length).toBe(1);
  expect(sends[0]!.body).toContain("Holding this for now");
  // a hold is not a decision: the reply went, the card did NOT complete
  await expect(page.locator(".invoicesec")).toContainText("Sent:");
  await expect(page.locator(".bigcard")).toContainText("Harbor Works");
});

test("a send that fails says so and does not pretend it went", async ({ page, context }) => {
  const { sends } = await openFeed(page, context, { sendStatus: 403 });
  await page.getByRole("button", { name: /Reply “Approved\.”/ }).click();

  await expect.poll(() => sends.length).toBe(1);
  await expect(page.locator("#toast.show")).toContainText(/reconnect/i);
  // still offering the button, because nothing was actually sent
  await expect(page.getByRole("button", { name: /Reply “Approved\.”/ })).toBeVisible();
});

test("an ordinary email card offers no invoice buttons", async ({ page, context }) => {
  await openFeed(page, context, {
    card: {
      title: "Help center copy for review",
      snippet: "Design signed off, please approve the final draft when you can.",
      invoiceAsk: undefined,
      why: ["human email"],
    },
  });
  await expect(page.locator(".invoicesec")).toHaveCount(0);
});
