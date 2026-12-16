import { describe, expect, it } from "vitest";
import { issueStatusChip } from "../lib/status-chip";

/* The status chip on Linear cards — the one-glance answer to "is this task
 * already closed?". Closed states must carry their mark; unknown custom
 * state types must still render (neutral), and a card with no stored status
 * must render nothing rather than an empty chip. */

describe("issueStatusChip", () => {
  it("renders open states plainly, colored by type", () => {
    expect(issueStatusChip({ status: "In Progress", statusType: "started" })).toEqual({
      label: "In Progress",
      cls: "st-started",
    });
    expect(issueStatusChip({ status: "Triage", statusType: "triage" })).toEqual({
      label: "Triage",
      cls: "st-triage",
    });
  });

  it("marks closed states so they read without reading", () => {
    expect(issueStatusChip({ status: "Done", statusType: "completed" })).toEqual({
      label: "✓ Done",
      cls: "st-completed",
    });
    expect(issueStatusChip({ status: "Canceled", statusType: "canceled" })).toEqual({
      label: "✕ Canceled",
      cls: "st-canceled",
    });
  });

  it("an unknown custom state type still renders, neutrally", () => {
    expect(issueStatusChip({ status: "Waiting on vendor", statusType: "paused" })).toEqual({
      label: "Waiting on vendor",
      cls: "st-other",
    });
  });

  it("no stored status (bare notification, pre-change card) → no chip", () => {
    expect(issueStatusChip({})).toBeNull();
    expect(issueStatusChip({ status: "", statusType: "triage" })).toBeNull();
    expect(issueStatusChip({ status: "   " })).toBeNull();
  });
});
