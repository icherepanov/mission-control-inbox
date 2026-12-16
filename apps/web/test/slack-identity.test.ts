import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, unknown>();
vi.mock("@mission-control/db", () => ({
  getSetting: async (_db: unknown, key: string, fallback: unknown) => store.get(key) ?? fallback,
  setSetting: async (_db: unknown, key: string, value: unknown) => void store.set(key, value),
}));

import type { Db } from "@mission-control/db";
import { slackUserIdFor } from "../lib/slack-identity";

const db = {} as Db;
const answer = (body: unknown) => vi.fn(async () => Response.json(body)) as unknown as typeof fetch;

describe("slackUserIdFor", () => {
  beforeEach(() => store.clear());

  it("asks Slack once per token and never stores the token", async () => {
    const f = answer({ ok: true, user_id: "U0EXAMPLE01" });
    expect(await slackUserIdFor(db, "Alex@acme.example", "xoxp-one", f)).toBe("U0EXAMPLE01");
    expect(await slackUserIdFor(db, "alex@acme.example", "xoxp-one", f)).toBe("U0EXAMPLE01");
    expect(f).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([...store])).not.toContain("xoxp-one");
  });

  it("asks again when the token changed: it may be another account", async () => {
    await slackUserIdFor(db, "alex@acme.example", "xoxp-one", answer({ ok: true, user_id: "U0EXAMPLE01" }));
    const f = answer({ ok: true, user_id: "U0EXAMPLE02" });
    expect(await slackUserIdFor(db, "alex@acme.example", "xoxp-two", f)).toBe("U0EXAMPLE02");
  });

  it("gives up quietly on a refused token and does not remember the failure", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await slackUserIdFor(db, "alex@acme.example", "xoxp-bad", answer({ ok: false, error: "invalid_auth" }))).toBeUndefined();
    expect(await slackUserIdFor(db, "alex@acme.example", undefined)).toBeUndefined();
    expect(store.size).toBe(0);
    warn.mockRestore();
  });
});
