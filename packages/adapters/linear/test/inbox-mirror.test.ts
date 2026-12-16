/* The Linear inbox mirrors what the person does here, in Linear's own terms:
 * Done / Not relevant archive the notification (Linear's Done; reading alone
 * leaves it sitting in the inbox list), Wait snoozes it there until the same
 * moment, Undo puts it back. And one fact guards the read-sync: Linear drops a SNOOZED notification from its listing, exactly as if it were
 * archived, so a card waiting here must not read that absence as "handled". */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AdapterContext } from "@mission-control/core";
import { createLinearSourceWithClient } from "../src/source";
import type { LinearClientLike, LinearNotificationNode } from "../src/types";
import { archiveNotifications, restoreNotifications, snoozeNotifications } from "../src/write-back";

const NOW = Date.parse("2026-09-22T12:00:00Z");
beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterAll(() => vi.useRealTimers());

type Call = { op: string; id: string; input?: unknown };

function writer(opts: { canArchive?: boolean; archiveThrows?: string[] } = {}) {
  const calls: Call[] = [];
  const client: LinearClientLike = {
    async notifications() { return { nodes: [] }; },
    async issues() { return { nodes: [] }; },
    async issue() { throw new Error("not used"); },
    async notificationUpdate(id, input) {
      calls.push({ op: "update", id, input });
      return { success: true };
    },
    ...(opts.canArchive === false
      ? {}
      : {
          async notificationArchive(id: string) {
            if (opts.archiveThrows?.includes(id)) throw new Error("Entity not found");
            calls.push({ op: "archive", id });
            return { success: true };
          },
          async notificationUnarchive(id: string) {
            calls.push({ op: "unarchive", id });
            return { success: true };
          },
        }),
  };
  return { client, calls };
}

describe("Done archives, and falls back to read", () => {
  it("archives every notification behind the card", async () => {
    const { client, calls } = writer();
    expect(await archiveNotifications(client, ["a", "b"])).toEqual({ ok: true, archived: 2, readOnly: 0 });
    expect(calls).toEqual([{ op: "archive", id: "a" }, { op: "archive", id: "b" }]);
  });

  it("marks read what Linear will not archive, so nothing stays unread", async () => {
    const { client, calls } = writer({ archiveThrows: ["b"] });
    expect(await archiveNotifications(client, ["a", "b"])).toEqual({ ok: true, archived: 1, readOnly: 1 });
    expect(calls.find((c) => c.id === "b")).toMatchObject({ op: "update", input: { readAt: expect.any(String) } });
  });

  it("a client that cannot archive at all marks read", async () => {
    const { client, calls } = writer({ canArchive: false });
    expect(await archiveNotifications(client, ["a"])).toEqual({ ok: true, archived: 0, readOnly: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0].op).toBe("update");
  });
});

describe("Wait snoozes there until the same moment", () => {
  it("sends the wake time as snoozedUntilAt", async () => {
    const { client, calls } = writer();
    const wake = NOW + 3 * 36e5;
    expect(await snoozeNotifications(client, ["a"], wake)).toEqual({ ok: true, snoozed: 1 });
    expect(calls[0]).toEqual({ op: "update", id: "a", input: { snoozedUntilAt: new Date(wake).toISOString() } });
  });

  it("does nothing for a wait without a future time", async () => {
    const { client, calls } = writer();
    expect(await snoozeNotifications(client, ["a"], 0)).toEqual({ ok: true, snoozed: 0 });
    expect(await snoozeNotifications(client, ["a"], NOW - 1000)).toEqual({ ok: true, snoozed: 0 });
    expect(calls).toEqual([]);
  });
});

describe("Undo puts the Linear side back", () => {
  it("unarchives and unsnoozes, whichever the undone decision did", async () => {
    const { client, calls } = writer();
    expect(await restoreNotifications(client, ["a"])).toEqual({ ok: true, restored: 1 });
    expect(calls).toEqual([
      { op: "unarchive", id: "a" },
      { op: "update", id: "a", input: { snoozedUntilAt: null } },
    ]);
  });
});

describe("read-sync: a card waiting here is not 'archived in Linear'", () => {
  const T = NOW - 2 * 36e5;
  // Linear answers the by-id query but leaves the snoozed id out, as the real API does
  const client: LinearClientLike = {
    async notifications(v) {
      const wanted = (v?.filter as { id?: { in?: string[] } } | undefined)?.id?.in ?? [];
      return {
        nodes: wanted
          .filter((id) => id !== "snoozed")
          .map((id) => ({ id, type: "issueMention", createdAt: new Date(T).toISOString(), readAt: null })) as unknown as LinearNotificationNode[],
      };
    },
    async issues() { return { nodes: [] }; },
    async issue() { throw new Error("not used"); },
  };
  const ctx = {
    userId: "alex@acme.example",
    config: {
      owner: { email: "alex@acme.example", name: "Alex", firstName: "Alex", linearUserEmail: "alex@acme.example" },
      linear: { triageTeam: "GRO", triageStatus: "Triage", lookbackDays: 7 },
      slack: { lookbackDays: 3 },
      freshHours: 24,
    },
    credentials: { apiKey: "lin_api_fake" },
  } as unknown as AdapterContext;
  const card = (id: string, snoozedUntil: number | null) => ({
    id,
    kind: "issue_watch",
    ts: T,
    createdAt: T,
    snoozedUntil,
    sourceMeta: { notificationIds: ["snoozed"] },
  });
  // a second card keeps the answer non-empty, as a real sweep would
  const other = { id: "linear:other", kind: "issue_watch", ts: T, createdAt: T, sourceMeta: { notificationIds: ["present"] } };

  it("keeps a waiting card open although its notification is missing", async () => {
    const res = await createLinearSourceWithClient(client, ctx).checkHandled!([card("linear:w", NOW + 36e5), other]);
    expect(res.find((r) => r.id === "linear:w")).toBeUndefined();
  });

  it("still waits through the grace after the wake time", async () => {
    const res = await createLinearSourceWithClient(client, ctx).checkHandled!([card("linear:w", NOW - 5 * 60_000), other]);
    expect(res.find((r) => r.id === "linear:w")).toBeUndefined();
  });

  it("a card that is not waiting still resolves when Linear no longer has it", async () => {
    const res = await createLinearSourceWithClient(client, ctx).checkHandled!([card("linear:w", null), other]);
    expect(res.find((r) => r.id === "linear:w")?.evidence).toMatch(/archived/);
    const long = await createLinearSourceWithClient(client, ctx).checkHandled!([card("linear:w2", NOW - 36e5), other]);
    expect(long.find((r) => r.id === "linear:w2")?.evidence).toMatch(/archived/);
  });
});
