import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

/* Next loads .env.local into the SERVER process; the test process gets nothing.
 * Without SITE_GATE_TOKEN here the access-gate cookie is never set, and every
 * spec sits on the "Restricted" password page until it times out. Only the
 * handful of keys the tests need, and never overriding what the environment
 * already set (CI supplies its own). */
const E2E_KEYS = ["SITE_GATE_TOKEN", "E2E_BASE_URL"] as const;
const envLocal = fileURLToPath(new URL("./.env.local", import.meta.url));
if (existsSync(envLocal)) {
  for (const line of readFileSync(envLocal, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, key, raw] = m as unknown as [string, string, string];
    if (!(E2E_KEYS as readonly string[]).includes(key) || process.env[key]) continue;
    process.env[key] = raw.trim().replace(/^["']|["']$/g, "");
  }
}

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  /* One worker: specs share the dev user's session and local database. Every
   * write is stubbed (the fail-closed guard in e2e/helpers.ts); some specs read
   * the local feed, so in parallel one spec's stubs could race another's reads. */
  workers: 1,
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
  },
  webServer: process.env.E2E_NO_SERVER
    ? undefined
    : {
        command: "pnpm dev",
        url: "http://localhost:3000/login",
        reuseExistingServer: true,
        timeout: 60_000,
      },
});
