import { expect, test } from "@playwright/test";
import { passGate } from "./helpers";

/* Inbox auto-clear is OPT-IN. Everyone sees both switches OFF by default, the
 * instance owner included, flipping one saves an explicit
 * per-source choice through the profile API, the avatar menu leads here, and
 * the Linear connect step says out loud that nothing will be cleared until
 * they ask: an inbox that marks itself read makes a person miss @mentions. */

async function signIn(
  page: import("@playwright/test").Page,
  context: import("@playwright/test").BrowserContext,
) {
  await passGate(context);
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
}

test("the tuning page shows per-source switches, off by default, and saves an explicit choice", async ({
  page,
  context,
}) => {
  await signIn(page, context);
  const me = (await (await page.request.get("/api/profile")).json()) as {
    profile: { prefs?: { autoClear?: { linear?: boolean; gmail?: boolean } } } | null;
  };
  const stored = me.profile?.prefs?.autoClear ?? {};
  const expectLinear = stored.linear ?? false;
  const expectGmail = stored.gmail ?? false;

  const saves: { prefs?: { autoClear?: Record<string, boolean> } }[] = [];
  await page.route("**/api/profile", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    saves.push(route.request().postDataJSON());
    await route.fulfill({ json: { ok: true, profile: {} } });
  });

  await page.goto("/tuning#autoclear");
  const box = page.locator("#autoclear");
  await expect(box.getByRole("heading", { name: "Inbox auto-clear" })).toBeVisible();
  const linear = box.locator('[data-autoclear="linear"]');
  const gmail = box.locator('[data-autoclear="gmail"]');
  await expect(linear).toHaveAttribute("aria-checked", String(expectLinear));
  await expect(gmail).toHaveAttribute("aria-checked", String(expectGmail));

  // flipping Linear saves BOTH keys explicitly (an explicit false is a choice)
  await linear.click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].prefs?.autoClear).toEqual({ linear: !expectLinear, gmail: expectGmail });
  await expect(linear).toHaveAttribute("aria-checked", String(!expectLinear));
  // and the row explains what that state means in plain words
  await expect(box.locator(".acrow").first()).toContainText(
    !expectLinear ? /archived in Linear/ : /nothing is marked read in Linear/,
  );
  // the save is a personal patch: no org key rides along
  expect(Object.keys(saves[0].prefs ?? {})).toEqual(["autoClear"]);
});

test("the avatar menu links to the switches", async ({ page, context }) => {
  await signIn(page, context);
  await page.getByRole("button", { name: /Account and settings/ }).click();
  const item = page.getByRole("link", { name: /Inbox auto-clear/ });
  await expect(item).toBeVisible();
  await expect(item).toHaveAttribute("href", "/tuning#autoclear");
});

test("the Linear connect step promises every notification, and says where the switch is", async ({
  page,
  context,
}) => {
  await signIn(page, context);
  // the profile step saves the profile: never the real one
  await page.route("**/api/profile", (r) => (r.request().method() === "GET" ? r.fallback() : r.fulfill({ json: { ok: true } })));
  await page.goto("/onboarding");
  await page.getByRole("button", { name: /Set up my account/ }).click();
  await page.getByRole("button", { name: /Continue/ }).click(); // profile step
  await expect(page.getByRole("heading", { name: "Connect your tools" })).toBeVisible();
  await expect(page.locator(".ob-autoclear-note")).toHaveText(
    "Mission Control will show every Linear notification. You can turn on auto-clearing later, under Inbox auto-clear in the avatar menu.",
  );
});
