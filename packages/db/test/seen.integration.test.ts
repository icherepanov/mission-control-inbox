/* The seen map against a real Postgres: marks merge in one statement (A/E
 * fires them back to back), `since` is set once, and old marks drop out.
 * Skipped when no database is reachable. */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { like } from "drizzle-orm";
import { getDb, type Db } from "../src/client";
import * as t from "../src/schema";
import { getSetting, markSeen, startSeen, type SeenMap } from "../src/connections";

const RUN = `${Date.now()}-${process.pid}`;
const KEY = `seen:test-${RUN}@example.test`;

let db: Db;
let reachable = false;

beforeAll(async () => {
  db = getDb();
  try {
    await db.select().from(t.appSettings).limit(1);
    reachable = true;
  } catch {
    reachable = false;
  }
});

afterAll(async () => {
  if (!reachable) return;
  await db.delete(t.appSettings).where(like(t.appSettings.key, `seen:test-${RUN}%`));
});

const need = () => {
  if (!reachable) console.warn("[db tests] no database reachable — skipping");
  return reachable;
};
const read = () => getSetting<SeenMap | null>(db, KEY, null);

describe("markSeen", () => {
  it("starts the map once, then keeps its since", async () => {
    if (!need()) return;
    await startSeen(db, KEY, 1000);
    await startSeen(db, KEY, 2000);
    expect(await read()).toEqual({ since: 1000, ids: {} });
    await markSeen(db, KEY, "a", 5000, 0);
    expect(await read()).toEqual({ since: 1000, ids: { a: 5000 } });
  });

  it("loses no mark when many land at once, and a newer mark replaces an older one", async () => {
    if (!need()) return;
    await Promise.all(Array.from({ length: 12 }, (_, i) => markSeen(db, KEY, `card-${i}`, 6000 + i, 0)));
    await markSeen(db, KEY, "a", 7000, 0);
    const m = await read();
    expect(Object.keys(m!.ids)).toHaveLength(13);
    expect(m!.ids.a).toBe(7000);
    expect(m!.ids["card-11"]).toBe(6011);
  });

  it("drops marks older than keepAfter, never the one just written, and moves since up to it", async () => {
    if (!need()) return;
    await markSeen(db, KEY, "old", 10, 6005);
    const m = await read();
    expect(m!.ids.old).toBe(10);
    expect(m!.ids["card-0"]).toBeUndefined();
    expect(m!.ids["card-11"]).toBe(6011);
    // a card that lost its mark is older than since, so it still counts as seen
    expect(m!.since).toBe(6005);
  });

  it("creates the map on a first mark with since = now", async () => {
    if (!need()) return;
    const key = `${KEY}:fresh`;
    const before = Date.now();
    await markSeen(db, key, "x", 42, 0);
    const m = await getSetting<SeenMap | null>(db, key, null);
    expect(m!.ids).toEqual({ x: 42 });
    expect(m!.since).toBeGreaterThanOrEqual(before);
  });
});
