import { describe, expect, it } from "vitest";
import { drain } from "../lib/drain";
import { inboxView } from "../lib/inbox-view";
import type { FeedCard } from "../lib/types";

const NOW = Date.parse("2026-10-16T12:00:00Z");
let n = 0;
const card = (over: Partial<FeedCard>): FeedCard =>
  ({
    id: `c${++n}`,
    source: "linear",
    kind: "issue_watch",
    title: "t",
    fromName: "Dane",
    ts: NOW - n * 60_000,
    snippet: "",
    url: "",
    sourceMeta: {},
    digest: null,
    band: "P2",
    score: 10,
    why: [],
    fresh: true,
    state: "open",
    snoozedUntil: null,
    wokeFromWaiting: false,
    ...over,
  }) as FeedCard;
const plan = { bucket: "approve", action: { kind: "clear" }, rule: "r", title: "t", why: "w" } as FeedCard["proposal"];

describe("inboxView", () => {
  it("splits open cards into Needs you and I'll handle, fresh first", () => {
    const ask = card({ id: "ask", source: "slack", band: "P1" });
    const planned = card({ id: "plan", proposal: plan });
    const older = card({ id: "older", fresh: false, band: "P1" });
    const v = inboxView([older, planned, ask], new Set(), NOW);
    expect(v.me.map((c) => c.id)).toEqual(["ask", "older"]);
    expect(v.approve.map((c) => c.id)).toEqual(["plan"]);
    expect(v.open.map((c) => c.id)).toEqual(["ask", "older", "plan"]);
  });

  it("leaves out what is done, parked or auto-filed", () => {
    const v = inboxView(
      [
        card({ id: "done", state: "done" }),
        card({ id: "parked", snoozedUntil: NOW + 60_000 }),
        card({ id: "auto", band: "AUTO" }),
        card({ id: "woke", fresh: false, snoozedUntil: NOW - 60_000 }),
      ],
      new Set(),
      NOW,
    );
    expect(v.open.map((c) => c.id)).toEqual(["woke"]);
    expect(v.handled.map((c) => c.id)).toEqual(["done"]);
  });

  it("a needs-me verdict moves a planned card to Needs you", () => {
    const planned = card({ id: "p", proposal: plan });
    expect(inboxView([planned], new Set(["p"]), NOW).me.map((c) => c.id)).toEqual(["p"]);
  });
});

describe("drain", () => {
  it("keeps at most `limit` sends in flight and returns the failures", async () => {
    let inFlight = 0;
    let peak = 0;
    const failed = await drain([1, 2, 3, 4, 5, 6, 7], async (x) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      if (x === 3) throw new Error("boom");
      return x !== 6;
    }, 3);
    expect(peak).toBe(3);
    expect(failed.sort()).toEqual([3, 6]);
  });
});
