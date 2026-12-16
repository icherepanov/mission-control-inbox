import { expect, test } from "@playwright/test";
import { passGate } from "./helpers";

/* A Linear task on the card: properties, the whole activity NEWEST FIRST
 * right under the brief, a reply naming the comment it answers, the changes
 * in words, then the description, so that reading the task does not mean
 * opening Linear. Every route is stubbed: nothing reaches Linear. */

const T0 = Date.now() - 3 * 3600_000;
const H = 3600_000;
// the local calendar day, the way Linear stores a due date
const d = new Date();
const TODAY = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const card = {
  id: "linear:issue-9",
  source: "linear",
  kind: "issue_watch",
  title: "GRO-101 · Shorten the onboarding emails",
  fromName: "Dane Foley",
  ts: T0,
  snippet: "",
  url: "https://linear.app/acme/issue/GRO-101",
  sourceMeta: { key: "GRO-101", status: "In Progress", statusType: "started", dueDate: TODAY, assignee: "Jordan", priority: 2, project: "Onboarding", labels: ["Content"], creator: "Dane Foley" },
  digest: { gist: "g", line: "Jordan ships the shorter welcome email on Friday", facts: ["Goal: more trials finish setup", "Decided Mar 3, Jordan: two emails, not five"], ask: null, context: "", action: "read", u: 1 },
  band: "P1",
  score: 50,
  why: [],
  fresh: true,
  state: "open",
  snoozedUntil: null,
  wokeFromWaiting: false,
  // what the sweep stored: only the newest comments
  thread: [{ from: "Jordan", ts: T0, text: "Agreed, shipping Friday" }],
};

const longSpec = "## Goal\nMore trials finish setup.\n\n" + "Details of the sequence and the numbers we read. ".repeat(60);

const detail = {
  description: longSpec,
  comments: [
    { id: "c1", from: "Dane Foley", ts: T0 - 5 * H, text: "which email first?", md: "https://linear.app/acme/profiles/alex which email first? ![draft](https://uploads.linear.app/a/draft.png)" },
    { id: "c2", from: "Alex Montgomery", me: true, ts: T0 - 4 * H, text: "The welcome email.", md: "The welcome email, see https://linear.app/acme/issue/GRO-87/email-templates" },
    { id: "c3", parentId: "c1", from: "Jordan", ts: T0, text: "Agreed, shipping Friday", md: "Agreed, shipping **Friday**" },
    { id: "c4", from: "Triage Agent", ts: T0 - H, text: "Triage report", md: "## Triage report\nA long automated report." },
  ],
  events: [{ ts: T0 - 4.5 * H, by: "Dane Foley", text: "moved it to In Progress, assigned it to Jordan" }],
  children: [{ identifier: "GRO-102", title: "Write the welcome email", state: "Done", url: "https://linear.app/x/GRO-102" }],
  attachments: [],
};

test("a Linear card shows the whole task: properties, the activity newest first, the changes, the description", async ({ page, context }) => {
  await passGate(context);
  await page.route("**/api/feed*", (r) =>
    r.fulfill({ json: { cards: [card], meta: { snoozeHour: 8, pendingEnrichment: 0, aiAvailable: true, sources: { linear: true }, lastSyncTs: Date.now(), isOwner: true } } }),
  );
  let fullCalls = 0;
  await page.route("**/api/items/*/full", (r) => {
    fullCalls++;
    return r.fulfill({ json: { detail } });
  });
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");

  // the deadline is the first thing on the card, before who and the headline
  const due = page.getByTestId("card-due");
  await expect(due).toHaveText(/^Due today/);
  await expect(due).toHaveClass(/crit/);
  await expect(page.locator(".chead > *").first()).toHaveAttribute("data-testid", "card-due");
  await expect(page.locator(".timeline")).not.toContainText(/due/i);
  // and it leads the task's row in the list on the left
  const rowDue = page.getByTestId("inbox-row").getByTestId("row-due");
  await expect(rowDue).toHaveText("Due today");
  await expect(rowDue).toHaveClass(/crit/);
  await expect(page.locator('[data-testid="inbox-row"] .ib-text > *').first()).toHaveAttribute("data-testid", "row-due");

  // the brief: each fact's label in bold
  await expect(page.locator(".facts .factlabel").first()).toHaveText("Goal:");
  await expect(page.locator(".facts .factlabel").nth(1)).toHaveText("Decided Mar 3, Jordan:");

  const body = page.getByTestId("issue-body");
  await expect(body).toBeVisible();
  // properties, the way Linear lists them
  await expect(body.locator(".issue-props")).toContainText("AssigneeJordan");
  await expect(body.locator(".issue-props")).toContainText("PriorityHigh");
  await expect(body.locator(".issue-props")).toContainText("ProjectOnboarding");
  // the activity comes before the description, newest first
  const sections = body.locator(".issue-sec .flowlabel");
  await expect(sections.nth(0)).toHaveText("Activity · 4 comments, newest first");
  await expect(sections.nth(1)).toHaveText("Description");
  const feed = body.locator(".issue-feed > li");
  await expect(feed).toHaveCount(5);
  // Jordan's reply is the newest, so it leads, and says whose comment it answers
  await expect(feed.nth(0).locator(".ic-h")).toContainText("Jordan replied to Dane Foley");
  await expect(feed.nth(0).locator(".ic-b b")).toHaveText("Friday");
  await expect(feed.nth(1).locator("details.ic-bot")).not.toHaveAttribute("open", "");
  // the viewer's own comment says You
  await expect(feed.nth(2).locator(".ic-h b")).toHaveText("You");
  await expect(feed.nth(2)).toContainText("GRO-87");
  // the change, in words, between the comments
  await expect(feed.nth(3)).toHaveClass(/ie/);
  await expect(feed.nth(3)).toContainText("Dane Foley moved it to In Progress, assigned it to Jordan");
  // the oldest comment is last; people by name, pictures inline through the proxy
  await expect(feed.nth(4).locator(".ic-h b")).toHaveText("Dane Foley");
  await expect(feed.nth(4).locator(".mention")).toHaveText("@alex");
  await expect(feed.nth(4).locator("img.mdimg")).toHaveAttribute("src", /\/api\/linear\/file\?u=/);
  // the description is on the card, not behind a click; a long one folds, F unfolds it
  await expect(body.locator(".issue-desc h2")).toHaveText("Goal");
  await expect(body.locator(".issue-desc")).toHaveClass(/folded/);
  await page.keyboard.press("f");
  await expect(body.locator(".issue-desc")).not.toHaveClass(/folded/);
  // sub-issues
  await expect(body.locator(".issue-children")).toContainText("GRO-102 Write the welcome email Done");
  expect(fullCalls).toBeGreaterThan(0);
});
