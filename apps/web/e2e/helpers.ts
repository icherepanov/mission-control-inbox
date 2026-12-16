import type { BrowserContext, Page } from "@playwright/test";

/* Shared plumbing for the browser tests: getting past the access gate, signing
 * in, and waiting for a feed that is actually painted. */

/** The password gate in front of a deployed app. Absent
 * locally, which is why this is conditional rather than required. */
export async function passGate(context: BrowserContext): Promise<void> {
  /* FAIL CLOSED. The local database can hold real data behind real tokens,
   * and most writes reach a real source (Done marks a Slack thread read, a
   * reply sends an email). So under every page of every context, any /api
   * write a spec did not stub itself is refused with 599 and never reaches
   * the server; reads pass through. Sign-in and the access gate are the only
   * writes allowed. A spec's own page.route always wins: page routes are
   * matched before context routes. */
  await context.route("**/api/**", (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (req.method() === "GET" || /^\/api\/(auth|gate)(\/|$)/.test(pathname)) return route.fallback();
    // the writes every screen makes on its own: usage events and a card seen
    // (it stays local)
    if (pathname === "/api/events" || pathname === "/api/seen") return route.fulfill({ json: { ok: true } });
    return route.fulfill({ status: 599, json: { error: `e2e: unstubbed ${req.method()} ${pathname}` } });
  });
  /* The app syncs on load and on every tab wake-up. Unstubbed, that would run
   * a REAL sweep with the local tokens on every spec: new cards pulled into
   * the database mid-test, and a sweep's own writes (auto-read, groom)
   * reaching a real Slack/Linear/Gmail. GET or POST, it never reaches the
   * server. Registered after the guard, so it runs first. */
  await context.route(/\/api\/sync(\?|$)/, (route) => route.fulfill({ json: { ok: true, sweeps: [] } }));
  const gateToken = process.env.SITE_GATE_TOKEN;
  if (!gateToken) return;
  const { hostname } = new URL(process.env.E2E_BASE_URL ?? "http://localhost:3000");
  await context.addCookies([{ name: "mc_gate", value: gateToken, domain: hostname, path: "/" }]);
}

/** Sign in and land on the feed. Note this needs `next dev`: `next start` sets
 * NODE_ENV=production, which disables ALLOW_DEV_LOGIN. */
export async function signIn(page: Page, context: BrowserContext): Promise<void> {
  await passGate(context);
  await page.goto("/login");
  await page.getByRole("button", { name: /Dev login/ }).click();
  await page.waitForURL("**/");
}

/** Sign in, then wait for the feed to have finished its first paint: a card,
 * or an honest empty state. Without the wait a test races the initial sync. */
export async function openFeed(page: Page, context: BrowserContext): Promise<void> {
  await signIn(page, context);
  await page.locator(".bigcard, .empty, .emptywrap").first().waitFor({ timeout: 20_000 });
}

/**
 * Press a PHYSICAL key, as a chosen keyboard layout would report it.
 *
 * Playwright's own `keyboard.press` always sends the US-layout character, so it
 * cannot reproduce what this exists for: on a Russian layout the D key sends
 * key "в" with code "KeyD", and a keymap reading `key` goes dead. Dispatching
 * the event lets a test state both halves independently.
 */
export async function pressPhysical(
  page: Page,
  code: string,
  key: string,
  modifiers: { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean } = {},
): Promise<void> {
  await page.evaluate(
    ([code, key, mods]) => {
      const el = document.activeElement ?? document.body;
      el.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: code as string,
          key: key as string,
          bubbles: true,
          cancelable: true,
          ...(mods as object),
        }),
      );
    },
    [code, key, modifiers] as const,
  );
}

/** A non-Latin layout to test the keymap with: what the Russian one prints on
 * each physical key the app binds, as macOS and Windows send it. */
export const RU: Record<string, string> = {
  KeyB: "и",
  KeyD: "в",
  KeyW: "ц",
  KeyS: "ы",
  KeyX: "ч",
  KeyO: "щ",
  KeyQ: "й",
  KeyT: "е",
  KeyZ: "я",
  KeyV: "м",
  KeyJ: "о",
  KeyK: "л",
  KeyA: "ф",
  KeyE: "у",
  KeyF: "а",
  KeyG: "п",
  KeyR: "к",
};
