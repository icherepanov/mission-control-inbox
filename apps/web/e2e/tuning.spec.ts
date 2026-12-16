import { expect, test } from "@playwright/test";
import { passGate } from "./helpers";

/* "What matters to me": the personal tuning flow, driven the way a teammate
 * drives it — including the microphone.
 *
 * Chromium's fake capture device gives a real MediaRecorder over a synthetic
 * stream, so the recorder lifecycle in lib/dictation is exercised for real; only
 * transcription and interpretation are stubbed, since those are an OpenAI bill
 * and an LLM's opinion.
 *
 * The invariants: nothing is applied from speech alone (chips first), the person
 * can delete anything before saving, and the save carries ONLY the five personal
 * keys, never an org list.
 */

test.use({
  permissions: ["microphone"],
  launchOptions: {
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
    ],
  },
});

const PROFILE = {
  userId: "helen@acme.example",
  isOwner: false,
  profile: { name: "Helen Ward", firstName: "Helen", role: "Operations", prefs: {} },
  sources: { gmail: true, slack: true, linear: true },
  org: { company: "Acme", triageTeam: "GRO" },
};

async function openTuning(
  page: import("@playwright/test").Page,
  context: import("@playwright/test").BrowserContext,
) {
  await passGate(context);
  await page.route("**/api/profile", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: PROFILE });
    return route.fallback();
  });
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.goto("/tuning");
  await expect(page.getByRole("heading", { name: "What matters to me" })).toBeVisible();
}

test("one spoken answer becomes editable chips, and only what is left gets saved", async ({
  page,
  context,
}) => {
  await page.route("**/api/ai/transcribe", (route) =>
    route.fulfill({
      json: { text: "Dane can never wait, I'm driving the website redesign, product-launch is my channel" },
    }),
  );
  await page.route("**/api/ai/tune", (route) =>
    route.fulfill({
      json: {
        proposal: {
          people: ["Dane Foley"],
          focus: ["website redesign", "webinar"],
          channels: ["product-launch"],
          defer: [],
          role: null,
          startHour: null,
          summary: "Got it: Dane first, the website redesign before anything else.",
        },
      },
    }),
  );
  const saves: unknown[] = [];
  await page.route("**/api/profile", async (route) => {
    if (route.request().method() === "PUT") {
      saves.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true, profile: PROFILE.profile } });
    }
    return route.fallback();
  });

  await openTuning(page, context);

  // talk: the real recorder runs against Chromium's fake device
  await page.getByRole("button", { name: /Talk to me/ }).click();
  await expect(page.locator(".vorb.listening")).toBeVisible();
  // let the recorder actually collect audio: a blob under 1200 bytes is treated
  // as silence and never reaches transcription (see MIN_AUDIO_BYTES)
  await page.waitForTimeout(1600);
  await page.getByRole("button", { name: /^Done \(/ }).click();

  // what was understood arrives as chips, with a sentence in plain words
  await expect(page.locator(".tune-note")).toContainText("Dane first");
  await expect(page.locator(".chip", { hasText: "Dane Foley" })).toBeVisible();
  await expect(page.locator(".chip", { hasText: "website redesign" })).toBeVisible();
  await expect(page.locator(".chip", { hasText: "product-launch" })).toBeVisible();

  // nothing is saved yet
  expect(saves).toHaveLength(0);

  // the person deletes one they did not mean and types one that was missed
  await page.locator(".chip", { hasText: "webinar" }).getByRole("button").click();
  await expect(page.locator(".chip", { hasText: "webinar" })).toHaveCount(0);
  const deferInput = page.locator(".tune-sec", { hasText: "What can wait" }).locator("input");
  await deferInput.fill("recruiting");
  await deferInput.press("Enter");

  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".hint", { hasText: "next sync scores with this" })).toBeVisible();

  expect(saves).toHaveLength(1);
  const body = saves[0] as { prefs: Record<string, string[] | unknown> };
  // the page renders what this person already had stored, so assert about what
  // THIS session did: what was understood is saved, what was deleted is not
  expect(body.prefs.vips).toContain("Dane Foley");
  expect(body.prefs.focus).toContain("website redesign");
  expect(body.prefs.focus).not.toContain("webinar");
  expect(body.prefs.channels).toContain("product-launch");
  expect(body.prefs.defer).toContain("recruiting");
  expect(body.prefs.tunedBy).toBe("voice");
  // the org lists are not this screen's business, and the route would refuse them
  for (const orgKey of ["team", "autoSenders", "autoSubjects", "securityKeywords", "mutes"]) {
    expect(body.prefs).not.toHaveProperty(orgKey);
  }
});

test("typing works for anyone who does not want to talk", async ({ page, context }) => {
  await page.route("**/api/ai/tune", (route) =>
    route.fulfill({
      json: {
        proposal: { people: ["Felix"], focus: [], channels: [], defer: [], summary: "Noted." },
      },
    }),
  );
  const saves: unknown[] = [];
  await page.route("**/api/profile", async (route) => {
    if (route.request().method() === "PUT") {
      saves.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true, profile: PROFILE.profile } });
    }
    return route.fallback();
  });
  await openTuning(page, context);

  await page.getByRole("button", { name: /or type it/ }).click();
  await page.locator("textarea.voicedraft").fill("Felix is the one I can't keep waiting");
  await page.getByRole("button", { name: "Read it" }).click();
  await expect(page.locator(".chip", { hasText: "Felix" })).toBeVisible();

  await page.getByRole("button", { name: "Save" }).click();
  const body = saves[0] as { prefs: Record<string, string[] | unknown> };
  expect(body.prefs.vips).toContain("Felix");
  // they never spoke, and the profile records that
  expect(body.prefs.tunedBy).toBe("form");
});

test("a failed interpretation says so and changes nothing", async ({ page, context }) => {
  await page.route("**/api/ai/tune", (route) =>
    route.fulfill({ status: 503, json: { error: "AI unavailable", unavailable: true } }),
  );
  await openTuning(page, context);

  await page.getByRole("button", { name: /or type it/ }).click();
  await page.locator("textarea.voicedraft").fill("Dane first");
  await page.getByRole("button", { name: "Read it" }).click();

  await expect(page.locator(".hint", { hasText: "AI unavailable" })).toBeVisible();
  // nothing was understood, so nothing new appears: whatever this person had
  // stored before is still exactly what is on screen
  await expect(page.locator(".chip", { hasText: "Dane" })).toHaveCount(0);
  // and with no change to save, the button stays inert
  await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
});

test("the onboarding step offers the same flow, and can be skipped", async ({ page, context }) => {
  await page.route("**/api/ai/tune", (route) =>
    route.fulfill({
      json: { proposal: { people: ["Dane Foley"], focus: [], channels: [], defer: [], summary: "Noted." } },
    }),
  );
  // every onboarding step saves the profile: never the real one
  await page.route("**/api/profile", (r) => (r.request().method() === "GET" ? r.fallback() : r.fulfill({ json: { ok: true } })));
  await passGate(context);
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
  await page.goto("/onboarding");

  // Welcome → You → Connect → What matters
  await page.getByRole("button", { name: /Set up my account/ }).click();
  await expect(page.locator(".ob-step", { hasText: "What matters" })).toBeVisible();
  await page.getByRole("button", { name: /Continue/ }).click(); // profile step (prefilled)
  await page.getByRole("button", { name: /Continue/ }).click(); // connect step
  await expect(page.getByRole("heading", { name: "What matters to you" })).toBeVisible();

  // the same interview, and it is skippable like every step but the profile
  await page.getByRole("button", { name: /or type it/ }).click();
  await page.locator("textarea.voicedraft").fill("Dane can't wait");
  await page.getByRole("button", { name: "Read it" }).click();
  await expect(page.locator(".chip", { hasText: "Dane Foley" })).toBeVisible();
  await page.getByRole("button", { name: /Skip for now/ }).click();
  await expect(page.getByRole("heading", { name: "How it works" })).toBeVisible();
});
