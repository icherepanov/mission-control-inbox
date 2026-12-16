import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const globalForDb = globalThis as unknown as {
  __mcSql?: ReturnType<typeof postgres>;
};

export function getDb() {
  const url =
    process.env.DATABASE_URL ?? "postgres://localhost:5432/mission_control_dev";
  if (!globalForDb.__mcSql) {
    globalForDb.__mcSql = postgres(url, { max: 10, onnotice: () => {} });
  }
  return drizzle(globalForDb.__mcSql, { schema });
}

export type Db = ReturnType<typeof getDb>;
export { schema };
