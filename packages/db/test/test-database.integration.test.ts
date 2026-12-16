/* The guard behind every other integration test: they talk to a database
 * whose name says "test", never to mission_control_dev (the owner's data). */
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "../src/client";

describe("integration tests", () => {
  it("run on the test database", async () => {
    let name: string;
    try {
      const rows = await getDb().execute<{ name: string }>(sql`select current_database() as name`);
      name = rows[0]!.name;
    } catch {
      return; // no Postgres here: the integration tests skip
    }
    expect(name).toMatch(/test/);
  });
});
