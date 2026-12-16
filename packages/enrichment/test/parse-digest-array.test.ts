import { describe, expect, it } from "vitest";
import { parseDigestArray } from "../src/index";
import { fixtureText } from "./helpers";
import fencedFixture from "../fixtures/anthropic.digest-reply.fenced.json";
import unfencedFixture from "../fixtures/anthropic.digest-reply.unfenced.json";
import proseFixture from "../fixtures/anthropic.digest-reply.prose.json";
import brokenFixture from "../fixtures/anthropic.digest-reply.broken.json";

describe("parseDigestArray", () => {
  it("parses a markdown-fenced JSON array (sample reply)", () => {
    const arr = parseDigestArray(fixtureText(fencedFixture));
    expect(arr).toHaveLength(4);
    expect((arr[0] as { id: string }).id).toBe("slack:C0EXAMPLE01:1752761000.123400");
  });

  it("parses an unfenced JSON array (sample reply)", () => {
    const arr = parseDigestArray(fixtureText(unfencedFixture));
    expect(arr).toHaveLength(3);
    expect((arr[2] as { u: number }).u).toBe(3);
  });

  it("parses an array wrapped in prose (sample reply)", () => {
    const arr = parseDigestArray(fixtureText(proseFixture));
    expect(arr).toHaveLength(2);
    expect((arr[1] as { id: string }).id).toBe("linear:GRO-148");
  });

  it("recovers objects from a trailing-comma-broken array (sample truncated reply)", () => {
    const arr = parseDigestArray(fixtureText(brokenFixture));
    // JSON.parse fails on the trailing comma; line-by-line extraction
    // recovers the two intact objects (partial result, never a throw).
    expect(arr.length).toBeGreaterThanOrEqual(1);
    expect(arr.length).toBeLessThanOrEqual(2);
    expect((arr[0] as { action: string }).action).toBe("decide");
  });

  it("returns [] for empty input", () => {
    expect(parseDigestArray("")).toEqual([]);
    expect(parseDigestArray("   \n  ")).toEqual([]);
  });

  it("returns [] for hopeless prose with no JSON", () => {
    expect(parseDigestArray("Sorry, I cannot triage these items right now.")).toEqual([]);
  });

  it("never throws on garbage", () => {
    expect(() => parseDigestArray("[{{{]}")).not.toThrow();
    expect(parseDigestArray("[{{{]}")).toEqual([]);
  });
});
