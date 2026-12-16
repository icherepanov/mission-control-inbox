import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      "config",
      "packages/core",
      "packages/db",
      "packages/adapters/*",
      "packages/enrichment",
      "apps/web",
    ],
  },
});
