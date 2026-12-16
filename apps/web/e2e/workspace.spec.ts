import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

/* The first multi-company step. Two things must hold from day one: the
 * instance owner is an admin of workspace #1 without doing anything, and a
 * plain member who reaches /admin sees a refusal in words, not a broken page. */

test("the owner is an admin of workspace #1 and can invite", async ({ page, context }) => {
  await signIn(page, context);
  /* The membership is real (the dev user's own workspace row); invitations
   * are not: creating one would write a row into the database on every run.
   * The list is the real one plus what this spec "created". */
  const made: { id: number; email: string; role: string; token: string }[] = [];
  await page.route("**/api/workspace", async (r) => {
    const real = (await (await r.fetch()).json()) as { invitations?: unknown[] };
    const invitations = [...(real.invitations ?? []), ...made.map((i) => ({ ...i, link: `/login?invite=${i.token}` }))];
    await r.fulfill({ json: { ...real, invitations } });
  });
  await page.route("**/api/workspace/invitations", async (r) => {
    const b = r.request().postDataJSON() as { email?: string; role?: string; id?: number };
    if (r.request().method() === "POST") {
      const inv = { id: 900_000 + made.length, email: b.email ?? "", role: b.role ?? "member", token: `t${made.length}` };
      made.push(inv);
      return r.fulfill({ json: { ...inv, link: `/login?invite=${inv.token}` } });
    }
    made.splice(made.findIndex((i) => i.id === b.id), 1);
    return r.fulfill({ json: { ok: true } });
  });
  // the menu offers the page to an admin
  await page.locator(".pm-avatar").click();
  await page.getByRole("link", { name: /Workspace/ }).click();
  await page.waitForURL("**/admin");

  await expect(page.getByTestId("members")).toBeVisible();
  await expect(page.getByTestId("members")).toContainText("admin");

  const email = `invitee-${Date.now()}@elsewhere.test`;
  await page.getByTestId("invite-email").fill(email);
  await page.getByRole("button", { name: /Create invite link/ }).click();
  await expect(page.getByTestId("invite-link")).toContainText("/login?invite=");
  await expect(page.getByTestId("invitations")).toContainText(email);

  // and the link can be taken back
  const row = page.getByTestId("invitations").locator("tr", { hasText: email });
  await row.getByRole("button", { name: "Revoke" }).click();
  await expect(page.getByTestId("invitations").locator("tr", { hasText: email })).toHaveCount(0);
});

test("a member sees the refusal in words", async ({ page, context }) => {
  await signIn(page, context);
  await page.route("**/api/workspace", (route) =>
    route.fulfill({
      json: {
        workspace: { id: "w1", name: "Globex", domain: "globex.example", plan: "free" },
        me: { userId: "someone@globex.example", role: "member", admin: false },
      },
    }),
  );
  await page.goto("/admin");
  await expect(page.getByTestId("admin-denied")).toBeVisible();
  await expect(page.getByTestId("members")).toHaveCount(0);
});

test("the feed carries the viewer's workspace role", async ({ page, context }) => {
  await signIn(page, context);
  const res = await page.request.get("/api/feed");
  const json = (await res.json()) as { meta: { workspaceRole?: string; isOwner: boolean } };
  expect(json.meta.workspaceRole).toBe("admin");
});
