import { expect, test, type Page } from "@playwright/test";
import { passGate, pressPhysical, RU } from "./helpers";

/* What is new: a dot on a row with something not seen yet, a seen plan that
 * steps back, the count of new cards in Needs you in the tab title, a card
 * that counts as seen after a second on screen, and a notification once when
 * a card in Needs you turns new. "Looking" means the tab is focused, which a
 * headless browser cannot toggle, so the page's hasFocus is driven by the
 * test. Every route is stubbed: nothing is written. */

const NOW = Date.now();
const MIN = 60_000;

type Over = { seenTs?: number; plan?: boolean; score?: number };
function card(id: string, from: string, line: string, ts: number, o: Over = {}) {
  return {
    id,
    source: "slack",
    kind: "dm",
    title: `DM · ${from}`,
    fromName: from,
    channel: `DM · ${from}`,
    ts,
    snippet: line,
    transcript: [{ from, ts, text: line }],
    url: "https://acme.slack.com/archives/D1/p1",
    sourceMeta: {},
    digest: { gist: line, line, facts: [], ask: null, context: "", action: "read", u: 1 },
    band: "P1",
    score: o.score ?? 40,
    why: [],
    fresh: true,
    state: "open",
    snoozedUntil: null,
    wokeFromWaiting: false,
    seenTs: o.seenTs,
    ...(o.plan ? { proposal: { bucket: "approve", action: { kind: "clear" }, rule: "fyi", title: "Close it", why: "Nothing to answer" } } : {}),
  };
}

const base = () => [
  card("ask-new", "Rory Lane", "asks which draft goes first", NOW - MIN, { seenTs: NOW - 10 * MIN, score: 60 }),
  card("ask-seen", "Dana", "sent the budget sheet", NOW - 20 * MIN, { seenTs: NOW - 20 * MIN }),
  card("plan-seen", "Bot", "posted the weekly digest", NOW - 30 * MIN, { seenTs: NOW - 30 * MIN, plan: true }),
  card("plan-new", "Jordan", "merged the search fix", NOW - 5 * MIN, { seenTs: NOW - 60 * MIN, plan: true }),
];
const fresh = card("ask-2", "Theo Park", "needs the event form signed today", NOW, { seenTs: NOW - MIN, score: 90 });

/** The feed (whatever `cards` holds when it is read), every write stubbed and
 * recorded, focus under the test's control, and a fake Notification. */
async function setup(page: Page, opts: { mode?: string; focused?: boolean; permission?: string } = {}) {
  await passGate(page.context());
  const state = { cards: base(), seen: [] as { itemId: string; ts: number }[] };
  await page.route("**/api/feed*", (r) =>
    r.fulfill({
      json: {
        cards: state.cards,
        meta: { snoozeHour: 8, pendingEnrichment: 0, aiAvailable: true, sources: {}, lastSyncTs: Date.now(), isOwner: true },
      },
    }),
  );
  await page.route("**/api/seen", (r) => {
    state.seen.push(r.request().postDataJSON());
    return r.fulfill({ json: { ok: true } });
  });
  await page.addInitScript(
    ({ mode, focused, permission }) => {
      const w = window as unknown as Record<string, unknown>;
      w.__focus = focused;
      document.hasFocus = () => w.__focus as boolean;
      if (mode) localStorage.setItem("mc_notify", mode);
      else localStorage.removeItem("mc_notify");
      const made: { title: string; body?: string; tag?: string; n: unknown }[] = [];
      w.__notes = made;
      w.__asked = 0;
      class FakeNotification {
        static permission = permission;
        static async requestPermission() {
          w.__asked = (w.__asked as number) + 1;
          FakeNotification.permission = "granted";
          return "granted";
        }
        onclick: (() => void) | null = null;
        constructor(title: string, o: { body?: string; tag?: string } = {}) {
          made.push({ title, body: o.body, tag: o.tag, n: this });
        }
        close() {}
      }
      w.Notification = FakeNotification;
    },
    { mode: opts.mode ?? "", focused: opts.focused ?? false, permission: opts.permission ?? "granted" },
  );
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await expect(page.getByTestId("inbox-row")).toHaveCount(4);
  return state;
}

const setFocus = (page: Page, on: boolean) =>
  page.evaluate((v) => {
    (window as unknown as Record<string, unknown>).__focus = v;
    window.dispatchEvent(new Event(v ? "focus" : "blur"));
  }, on);
/** read the feed again: a focus return reads it when 3s passed since the last read */
async function reread(page: Page) {
  await page.waitForTimeout(3_200);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
}
const row = (page: Page, id: string) => page.locator(`[data-testid="inbox-row"][data-key="${id}"]`);
const notes = (page: Page) =>
  page.evaluate(() => ((window as unknown as { __notes: { title: string; tag?: string }[] }).__notes).map((n) => ({ title: n.title, tag: n.tag })));

test("new rows carry a dot, a seen plan steps back, the title counts what is new in Needs you, and a card on screen for a second is seen", async ({ page }) => {
  const state = await setup(page);

  await expect(row(page, "ask-new").getByTestId("row-new")).toBeVisible();
  await expect(row(page, "plan-new").getByTestId("row-new")).toBeVisible();
  await expect(row(page, "ask-seen").getByTestId("row-new")).toHaveCount(0);
  // a seen plan steps back; what needs you never does
  await expect(row(page, "plan-seen")).toHaveClass(/recede/);
  await expect(row(page, "plan-new")).not.toHaveClass(/recede/);
  await expect(row(page, "ask-seen")).not.toHaveClass(/recede/);
  // only Needs you counts: one new there (the new plan is not yours to do)
  await expect(page).toHaveTitle("(1) Mission Control");

  // the tab is not focused: the card on screen stays new
  await page.waitForTimeout(1_500);
  expect(state.seen).toEqual([]);

  // the focus comes back: a second later the card on screen is seen, as of its version
  await setFocus(page, true);
  await expect(row(page, "ask-new").getByTestId("row-new")).toHaveCount(0);
  await expect(page).toHaveTitle("Mission Control");
  expect(state.seen).toEqual([{ itemId: "ask-new", ts: NOW - MIN }]);
  // a read that does not know yet (the stub never learns) does not bring the dot back
  await reread(page);
  await page.waitForTimeout(500);
  await expect(row(page, "ask-new").getByTestId("row-new")).toHaveCount(0);
  // a plan reached with the keys steps back once seen
  await pressPhysical(page, "KeyA", "a");
  await pressPhysical(page, "KeyA", "a");
  await expect(row(page, "plan-new")).toHaveClass(/cur/);
  await expect(row(page, "plan-new")).toHaveClass(/recede/);
});

test("a card that turns new in Needs you while the tab is in the background: one system notification, and its click opens the card", async ({ page }) => {
  const state = await setup(page, { mode: "on" });
  // what was there when the app opened is not news
  await page.waitForTimeout(500);
  expect(await notes(page)).toEqual([]);

  state.cards = [fresh, ...base()];
  await reread(page);
  await expect(row(page, "ask-2")).toBeVisible();
  await expect.poll(() => notes(page)).toEqual([{ title: "Theo Park", tag: "ask-2" }]);
  await expect(page).toHaveTitle("(2) Mission Control");

  // once: the next read says nothing more
  await reread(page);
  await page.waitForTimeout(500);
  expect(await notes(page)).toHaveLength(1);

  // a new reply on it is news again
  state.cards = [{ ...fresh, ts: NOW + MIN }, ...base()];
  await reread(page);
  await expect.poll(async () => (await notes(page)).length).toBe(2);

  // the click opens that card
  await page.evaluate(() => {
    const n = (window as unknown as { __notes: { n: { onclick: () => void } }[] }).__notes.at(-1)!.n;
    n.onclick();
  });
  await expect(row(page, "ask-2")).toHaveClass(/cur/);
});

test("while the tab is focused: a toast with Open, and Q opens the newest new card on a Russian keyboard too", async ({ page }) => {
  const state = await setup(page, { mode: "on", focused: true });
  // another card is being read
  await row(page, "ask-seen").click();
  await expect(row(page, "ask-seen")).toHaveClass(/cur/);

  state.cards = [fresh, ...base()];
  await reread(page);
  const toast = page.getByTestId("toast");
  await expect(toast).toContainText("New: Theo Park, needs the event form signed today");
  await expect(page.getByTestId("toast-action")).toHaveText(/Open\s*Q/);
  // no system notification while the tab is focused
  expect(await notes(page)).toEqual([]);

  await pressPhysical(page, "KeyQ", RU.KeyQ);
  await expect(row(page, "ask-2")).toHaveClass(/cur/);
  // a second on screen and it is seen; Q goes on to the next new one (the
  // click left Rory's card before it counted as seen)
  await expect(row(page, "ask-2").getByTestId("row-new")).toHaveCount(0);
  await pressPhysical(page, "KeyQ", "q");
  await expect(row(page, "ask-new")).toHaveClass(/cur/);
  await expect(row(page, "ask-new").getByTestId("row-new")).toHaveCount(0);
  // then nothing is new, and Q says so
  await pressPhysical(page, "KeyQ", "q");
  await expect(toast).toContainText("Nothing new for you");
});

test("S and the account menu switch notifications: off, on, sound only, on with sound; asking for permission once", async ({ page }) => {
  await setup(page, { permission: "default", focused: true });
  const toast = page.getByTestId("toast");
  await pressPhysical(page, "KeyS", "s");
  await expect(toast).toContainText("Notifications: On");
  expect(await page.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(1);
  await pressPhysical(page, "KeyS", RU.KeyS);
  await expect(toast).toContainText("Notifications: Sound only");
  expect(await page.evaluate(() => localStorage.getItem("mc_notify"))).toBe("sound");

  await page.getByRole("button", { name: "Account and settings" }).click();
  await expect(page.getByTestId("notify-mode")).toContainText("Sound only");
  await page.getByTestId("notify-mode").click();
  await expect(toast).toContainText("Notifications: On, with sound");
  // granted by then: not asked again
  expect(await page.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(1);
  await pressPhysical(page, "KeyS", "s");
  await expect(toast).toContainText("Notifications: Off");
  // both keys are on the keys sheet
  await pressPhysical(page, "Slash", "?", { shiftKey: true });
  await expect(page.getByTestId("keys-sheet")).toContainText("Open the newest new card in Needs you");
  await expect(page.getByTestId("keys-sheet")).toContainText("Notifications: off, on, sound only, on with sound");
});
