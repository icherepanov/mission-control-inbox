import { expect, test } from "@playwright/test";
import { passGate } from "./helpers";

/* The full HTML email, rendered on the card.
 *
 * The adapter half (extracting text/html, sanitizing it with a real parser,
 * inlining cid: images, the thread budget) is covered by unit tests in
 * packages/adapters/gmail. This is the browser half: the designed email is
 * actually visible and correctly sized, and NOTHING in it can execute — the
 * iframe sandbox is the boundary, so this test feeds the frame a script the
 * server-side pass would have removed and proves it still never runs.
 */

const T0 = 1785500000000;

/** A designed email: a wide layout table, a heading, a link, and enough rows
 * that a correctly measured frame must be far taller than its 60px floor. */
const ROWS = Array.from(
  { length: 14 },
  (_, i) => `<tr><td style="padding:14px;border-bottom:1px solid #eee">Line item ${i + 1}</td></tr>`,
).join("");
const EMAIL_HTML =
  '<div style="background:#f4f6f8;padding:20px">' +
  '<table width="600" cellpadding="0" cellspacing="0" bgcolor="#ffffff">' +
  '<tr><td align="center" style="padding:24px"><h1 style="color:#2b6cb0">Q3 Customer Report</h1></td></tr>' +
  ROWS +
  '<tr><td align="center" style="padding:20px">' +
  '<a href="https://acme.example/report" style="color:#2b6cb0">Open the full report</a>' +
  "</td></tr></table></div>" +
  // the sandbox must neutralize this even though the adapter would have stripped it
  "<script>window.parent.__pwned = 1;</script>";

function feed() {
  return {
    cards: [
      {
        id: "gmail:thread-report-1",
        source: "gmail",
        kind: "thread",
        title: "Q3 Customer Report | Globex",
        fromName: "Helen Ward",
        fromEmail: "helen@globex.example",
        ts: T0,
        snippet: "The Q3 customer report is attached below.",
        thread: [{ from: "Helen Ward", ts: T0, text: "The Q3 customer report is attached below." }],
        url: "https://mail.google.com/mail/?authuser=alex%40acme.example#all/thread-report-1",
        sourceMeta: {},
        digest: null,
        band: "P2",
        score: 20,
        why: ["human email"],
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
      aiAvailable: false,
      ownerFirst: "Alex",
      sources: { gmail: true },
      lastSyncTs: Date.now(),
      isOwner: true,
      mutes: {},
    },
  };
}

/** Two messages: one designed (html), one plaintext-only — the panel must
 * render each in its own right rather than forcing one shape on both. */
function full() {
  return {
    full: [
      { from: "Helen Ward", me: false, ts: T0 - 60_000, text: "The Q3 customer report is attached below.", html: EMAIL_HTML },
      { from: "Alex Montgomery", me: true, ts: T0, text: "Thanks Helen, reading it now." },
    ],
  };
}

test("the designed email renders whole, sized to its content, and cannot execute", async ({
  page,
  context,
}) => {
  await passGate(context);
  await page.route("**/api/feed*", (route) => route.fulfill({ json: feed() }));
  await page.route("**/api/items/**/full", (route) => route.fulfill({ json: full() }));

  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.locator(".bigcard").first().waitFor({ timeout: 20_000 });

  // the panel is opt-in; the summary is what a person clicks
  await page.getByText("Full email", { exact: false }).click();

  const frame = page.locator("iframe.emailframe");
  await expect(frame).toHaveCount(1);

  // the email's own content, rendered as designed
  const inner = page.frameLocator("iframe.emailframe");
  await expect(inner.getByRole("heading", { name: "Q3 Customer Report" })).toBeVisible();
  await expect(inner.getByRole("link", { name: "Open the full report" })).toBeVisible();
  await expect(inner.locator("td", { hasText: "Line item 14" })).toBeVisible();

  // sized to the content: not the 280px placeholder, not the 60px floor
  const box = await frame.boundingBox();
  expect(box!.height).toBeGreaterThan(500);
  const contentH = await inner
    .locator("body")
    .evaluate((b) => (b as HTMLElement).scrollHeight);
  // the whole document fits — no internal scrollbar hiding the tail
  expect(box!.height).toBeGreaterThanOrEqual(contentH);

  // scripts are dead: no allow-scripts in the sandbox, so the payload above
  // never touched the parent
  const sandbox = await frame.getAttribute("sandbox");
  expect(sandbox).not.toContain("allow-scripts");
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();

  // the plaintext message keeps its bubble
  await expect(page.locator(".emailfull .msg .b").filter({ hasText: "Thanks Helen" })).toBeVisible();
});

/* A frame laid out inside a CLOSED <details> has no height at all: a measured
 * 0 must not clamp it to a sliver when the panel opens again. */
test("reopening the panel still shows a full-height email, not a sliver", async ({
  page,
  context,
}) => {
  await passGate(context);
  await page.route("**/api/feed*", (route) => route.fulfill({ json: feed() }));
  await page.route("**/api/items/**/full", (route) => route.fulfill({ json: full() }));

  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.locator(".bigcard").first().waitFor({ timeout: 20_000 });

  const summary = page.getByText("Full email", { exact: false });
  await summary.click();
  await expect(page.locator("iframe.emailframe")).toHaveCount(1);
  const first = (await page.locator("iframe.emailframe").boundingBox())!.height;
  expect(first).toBeGreaterThan(500);

  await summary.click(); // close
  await page.waitForTimeout(3200); // past every measurement timer
  await summary.click(); // open again

  const frame = page.locator("iframe.emailframe");
  await expect(frame).toHaveCount(1);
  await expect(
    page.frameLocator("iframe.emailframe").getByRole("heading", { name: "Q3 Customer Report" }),
  ).toBeVisible();
  const again = (await frame.boundingBox())!.height;
  expect(again).toBeGreaterThan(500);
});
