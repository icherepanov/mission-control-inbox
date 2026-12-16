import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { fileURLToPath } from "node:url";
import { TEST_DATABASE_URL } from "../vitest.config";

/* The integration tests get a database of their own: the dev database may hold
 * real cards and settings, and some tests rewrite shared rows. This creates
 * mission_control_test on first use and migrates it; with no Postgres running,
 * the tests skip themselves. */
export default async function setup(): Promise<void> {
  const url = new URL(TEST_DATABASE_URL);
  const name = url.pathname.slice(1);
  if (!/test/.test(name)) throw new Error(`refusing to run integration tests on "${name}": its name must contain "test"`);
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const sql = postgres(admin.toString(), { max: 1, onnotice: () => {}, connect_timeout: 3 });
  try {
    const [row] = await sql`select 1 as ok from pg_database where datname = ${name}`;
    if (!row) await sql.unsafe(`create database "${name}"`);
  } catch {
    return; // no Postgres here: every integration test skips on its own
  } finally {
    await sql.end();
  }
  const conn = postgres(TEST_DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    await migrate(drizzle(conn), { migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)) });
  } finally {
    await conn.end();
  }
}
