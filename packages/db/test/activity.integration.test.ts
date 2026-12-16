/* What the assistant did, read back from audit_log and decisions, against a
 * real Postgres (the test database). Skipped when none is reachable. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb, type Db } from "../src/client";
import * as t from "../src/schema";
import { assistantActions, assistantCounts, closedBy } from "../src/activity";
import { listCorrections, saveCorrection } from "../src/learning";

const USER = `act-${Date.now()}-${process.pid}@test.invalid`;
let db: Db;
let reachable = false;
const H = 3600_000;
const now = Date.now();

beforeAll(async () => {
  db = getDb();
  try {
    await db.select().from(t.auditLog).limit(1);
    reachable = true;
  } catch {
    return;
  }
  const item = (id: string, title: string, state: string) => ({
    userId: USER, id, source: "gmail", kind: "thread", title, fromName: "x", ts: new Date(now - H),
    body: { snippet: "" }, urls: { canonical: `https://x/${id}`, related: [] }, sourceMeta: {}, contentHash: "h", state,
  });
  await db.insert(t.items).values([item("gmail:a", "Receipt", "done"), item("gmail:b", "Newsletter", "open")]);
  await db.insert(t.auditLog).values([
    { userId: USER, what: "gmail.auto_read", detail: { itemId: "gmail:a", rule: "named_noise" }, createdAt: new Date(now - H) },
    { userId: USER, what: "gmail.auto_read", detail: { itemId: "gmail:b", rule: "muted_sender" }, createdAt: new Date(now - 2 * H) },
    { userId: USER, what: "linear.triage_groomed", detail: { issue: "GRO-1", issueId: "zz", reason: "subtask" }, createdAt: new Date(now - 30 * H) },
    { userId: USER, what: "gmail.send", detail: {}, createdAt: new Date(now - H) },
  ]);
  await db.insert(t.decisions).values([
    { userId: USER, itemId: "gmail:a", action: "done", meta: {} },
    { userId: USER, itemId: "gmail:a", action: "external", meta: { evidence: "auto: routine notification (auto-read)" } },
  ]);
});
afterAll(async () => {
  if (!reachable) return;
  await db.delete(t.auditLog).where(eq(t.auditLog.userId, USER));
  await db.delete(t.decisions).where(eq(t.decisions.userId, USER));
  await db.delete(t.items).where(eq(t.items.userId, USER));
  await db.delete(t.facts).where(eq(t.facts.userId, USER));
});

describe("assistant activity", () => {
  it("counts its own actions per day, nothing of the owner's", async () => {
    if (!reachable) return;
    expect(await assistantCounts(db, USER, new Date(now - 24 * H))).toEqual({ email: 2, linear: 0, backlog: 0, rule: 0, total: 2 });
    expect((await assistantCounts(db, USER, new Date(now - 48 * H), new Date(now - 24 * H))).backlog).toBe(1);
  });

  it("lists them with the card, in plain words, newest first", async () => {
    if (!reachable) return;
    const a = await assistantActions(db, USER, new Date(now - 48 * H));
    expect(a.map((x) => [x.kind, x.title, x.why, x.closed])).toEqual([
      ["email", "Receipt", "routine notification", true],
      ["email", "Newsletter", "a sender you muted", false],
      ["backlog", "GRO-1", "subtask", true],
    ]);
  });

  it("names who closed a card from its newest decision", async () => {
    if (!reachable) return;
    const by = await closedBy(db, USER, ["gmail:a", "gmail:none"]);
    expect(by.get("gmail:a")?.by).toBe("assistant");
    expect(by.has("gmail:none")).toBe(false);
  });
});

describe("corrections", () => {
  it("keeps the newest corrections first, and only the last thirty", async () => {
    if (!reachable) return;
    for (let i = 0; i < 33; i++) await saveCorrection(db, USER, `note ${i}`);
    const all = await listCorrections(db, USER, 100);
    expect(all).toHaveLength(30);
    expect(all[0]).toBe("note 32");
    expect(all).not.toContain("note 2");
  });
});
