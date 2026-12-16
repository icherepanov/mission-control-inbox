/* The sync cron's fan-out: never more than `limit` users in flight, and once
 * the start budget is spent the rest are deferred to the next tick rather
 * than started late and killed by maxDuration. */

import { describe, expect, it } from "vitest";
import { mapLimit } from "../lib/cron";

describe("mapLimit", () => {
  it("keeps at most `limit` in flight and returns every result", async () => {
    let inFlight = 0;
    let peak = 0;
    const { results, skipped } = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return n * 10;
    });
    expect(peak).toBe(3);
    expect(skipped).toEqual([]);
    expect([...results.values()].sort((a, b) => a - b)).toEqual([10, 20, 30, 40, 50, 60, 70]);
  });

  it("defers what it could not start inside the budget", async () => {
    let clock = 0;
    const { results, skipped } = await mapLimit(
      ["a", "b", "c", "d"],
      1,
      async (x) => {
        clock += 100; // each run takes 100 "ms"
        return x;
      },
      { startBudgetMs: 150, now: () => clock },
    );
    expect([...results.keys()]).toEqual(["a", "b"]);
    expect(skipped).toEqual(["c", "d"]);
  });

  it("handles an empty list", async () => {
    expect(await mapLimit([], 4, async () => 1)).toEqual({ results: new Map(), skipped: [] });
  });
});
