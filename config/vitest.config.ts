import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { name: "@mission-control/config", include: ["test/**/*.test.ts"] },
});
