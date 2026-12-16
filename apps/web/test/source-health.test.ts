/* The header chip's source of truth: how one sync pass folds into stored
 * per-source health. */

import { describe, expect, it } from "vitest";
import { TRANSIENT_FAILURES_BEFORE_ERROR } from "@mission-control/core";
import { mergeSourceHealth } from "../lib/source-health";

const NOW = 1_800_000_000_000;

describe("mergeSourceHealth", () => {
  it("a dead credential is red on the first failure", () => {
    const out = mergeSourceHealth({}, [{ adapterId: "linear", error: "Authentication required, not authenticated" }], NOW);
    expect(out.linear).toMatchObject({ kind: "credential", failures: 1, ts: NOW });
    expect(out.linear.error).toContain("Authentication required");
  });

  it("a transient failure is amber until it repeats", () => {
    let health = {};
    for (let i = 1; i < TRANSIENT_FAILURES_BEFORE_ERROR; i++) {
      health = mergeSourceHealth(health, [{ adapterId: "linear", error: "GraphQL Error (Code: 503)" }], NOW);
      expect(health).toMatchObject({ linear: { kind: "transient", failures: i } });
      expect((health as Record<string, { error?: string }>).linear.error).toBeUndefined();
    }
    health = mergeSourceHealth(health, [{ adapterId: "linear", error: "GraphQL Error (Code: 503)" }], NOW);
    expect(health).toMatchObject({ linear: { error: expect.any(String), failures: TRANSIENT_FAILURES_BEFORE_ERROR } });
  });

  it("merges: a lane that did not run keeps its entry, a clean run clears its own", () => {
    const before = {
      linear: { error: "Authentication required", kind: "credential" as const, failures: 1, ts: 1 },
      slack: { warning: "missing scope", ts: 1 },
    };
    const out = mergeSourceHealth(before, [{ adapterId: "slack" }, { adapterId: "gmail", skipped: "already sweeping" }], NOW);
    expect(out.linear).toEqual(before.linear);
    expect(out.slack).toBeUndefined();
    expect(out.gmail).toBeUndefined();
    // the input is not mutated
    expect(before.slack).toBeDefined();
  });

  it("a degraded success is a warning, never an error", () => {
    const out = mergeSourceHealth({}, [{ adapterId: "slack", warnings: ["token predates channels:read"] }], NOW);
    expect(out.slack).toEqual({ warning: "token predates channels:read", ts: NOW });
  });
});
