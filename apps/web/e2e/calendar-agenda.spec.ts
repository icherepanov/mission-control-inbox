import { expect, test } from "@playwright/test";
import { passGate } from "./helpers";

/* The header's agenda dropdown, driven by a stubbed /api/calendar/next so the
 * layout can be checked without a live Google connection.
 *
 * A meeting with no call link (a focus block, say) must not offer an action
 * where there is nothing to join, and must keep the row's right edge.
 */

const dayAt = (h: number, m = 0) => {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.getTime();
};

test("agenda: every row ends in the same slot, and a call-less meeting says (no call)", async ({
  page,
  context,
}) => {
  await passGate(context);
  // noon, so "later today" exists at any hour the suite runs
  await page.clock.setFixedTime(dayAt(12));

  // stubbed BEFORE the first render, so the widget's own load() gets this
  await page.route("**/api/calendar/next", (route) =>
    route.fulfill({
      json: {
        connected: true,
        now: dayAt(12),
        events: [
          { id: "1", title: "Design review", startMs: dayAt(13, 10), endMs: dayAt(13, 40), allDay: false, meetUrl: "https://meet.google.com/aaa-bbbb-ccc" },
          { id: "2", title: "Focus time", startMs: dayAt(13, 45), endMs: dayAt(13, 55), allDay: false },
        ],
      },
    }),
  );

  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");

  // open the agenda from the header chip
  await page.locator(".calchip").click();
  const rows = page.locator(".calrow");
  await expect(rows).toHaveCount(2);

  // the meeting with a link offers Join; the one without says so plainly
  await expect(rows.nth(0).getByRole("button", { name: "Join" })).toBeVisible();
  await expect(rows.nth(1).getByRole("button", { name: "Join" })).toHaveCount(0);
  await expect(rows.nth(1).locator(".calnocall")).toHaveText("(no call)");
  // and it is not a link: nothing to open, nothing to click
  await expect(rows.nth(1).locator("a")).toHaveCount(0);

  // one right edge for the whole agenda
  const join = await rows.nth(0).locator(".caljoin-sm").boundingBox();
  const noCall = await rows.nth(1).locator(".calnocall").boundingBox();
  expect(join && noCall).toBeTruthy();
  expect(Math.abs((join!.x + join!.width) - (noCall!.x + noCall!.width))).toBeLessThanOrEqual(1);

  await page.locator(".calmenu").screenshot({ path: "e2e-artifacts/agenda.png" });
});
