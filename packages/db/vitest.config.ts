import { defineConfig } from "vitest/config";

/** Where the integration tests run: never the dev database, which may hold
 * real data (see test/global-setup.ts). */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://localhost:5432/mission_control_test";

export default defineConfig({
  test: {
    name: "@mission-control/db",
    include: ["test/**/*.test.ts"],
    globalSetup: ["test/global-setup.ts"],
    env: { DATABASE_URL: TEST_DATABASE_URL },
    // integration tests share one Postgres; keep them serial
    fileParallelism: false,
  },
});
