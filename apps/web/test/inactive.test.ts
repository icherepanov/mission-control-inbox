import { describe, expect, it } from "vitest";
import { PAUSE_AFTER_MS, shouldStampOpen, syncPlanFor } from "../lib/inactive";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

describe("syncPlanFor", () => {
  it("always syncs the owner, opened or not", () => {
    expect(syncPlanFor("alex@acme.example", "alex@acme.example", undefined, NOW)).toBe("sync");
    expect(syncPlanFor("alex@acme.example", "alex@acme.example", { ts: NOW - 90 * DAY }, NOW)).toBe("sync");
  });
  it("starts the clock for someone never seen open, and keeps syncing them", () => {
    expect(syncPlanFor("rory@acme.example", "alex@acme.example", undefined, NOW)).toBe("baseline");
    expect(syncPlanFor("rory@acme.example", "alex@acme.example", {}, NOW)).toBe("baseline");
  });
  it("pauses after 14 days without opening the app, and not a moment before", () => {
    expect(syncPlanFor("rory@acme.example", "alex@acme.example", { ts: NOW - 13 * DAY }, NOW)).toBe("sync");
    expect(syncPlanFor("rory@acme.example", "alex@acme.example", { ts: NOW - PAUSE_AFTER_MS }, NOW)).toBe("sync");
    expect(syncPlanFor("rory@acme.example", "alex@acme.example", { ts: NOW - PAUSE_AFTER_MS - 1 }, NOW)).toBe("paused");
    // the baseline the cron wrote ages the same way
    expect(syncPlanFor("rory@acme.example", "alex@acme.example", { ts: NOW - 15 * DAY, baseline: true }, NOW)).toBe("paused");
  });
});

describe("shouldStampOpen", () => {
  it("writes once an hour, and always over the cron's baseline", () => {
    expect(shouldStampOpen(undefined, NOW)).toBe(true);
    expect(shouldStampOpen({ ts: NOW - 10 * 60_000 }, NOW)).toBe(false);
    expect(shouldStampOpen({ ts: NOW - 61 * 60_000 }, NOW)).toBe(true);
    expect(shouldStampOpen({ ts: NOW - 60_000, baseline: true }, NOW)).toBe(true);
  });
});
