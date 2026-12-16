import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/* Unit tests for the app's pure logic — the keymap first, which has to behave
 * identically on a Latin and a Cyrillic keyboard and cannot be checked by
 * reading it. Components and routes are covered by Playwright (e2e/), not here:
 * this project deliberately has no jsdom, so it stays fast. */
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
  resolve: {
    alias: { "@": fileURLToPath(new URL("./", import.meta.url)) },
  },
});
