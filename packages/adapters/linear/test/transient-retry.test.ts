import { describe, expect, it } from "vitest";
import { withTransientRetry } from "../src/resolved-client";

/* Linear's edge answers with a 502/503 now and then. One retry after a pause
 * keeps the sweep alive and the Connections page free of a false error. */
describe("withTransientRetry", () => {
  it("retries a transient failure once and returns the second answer", async () => {
    let calls = 0;
    const raw = withTransientRetry(async () => {
      calls++;
      if (calls === 1) {
        throw new Error(
          "GraphQL Error (Code: 503) - upstream connect error or disconnect/reset before headers. reset reason: connection timeout",
        );
      }
      return { data: { ok: true } };
    }, 1);
    expect(await raw("query", {})).toEqual({ data: { ok: true } });
    expect(calls).toBe(2);
  });

  it("does not retry a rejected credential or an unknown error", async () => {
    let calls = 0;
    const dead = withTransientRetry(async () => {
      calls++;
      throw new Error("GraphQL Error (Code: 401) - Authentication required, not authenticated");
    }, 1);
    await expect(dead("q", {})).rejects.toThrow(/401/);
    expect(calls).toBe(1);
    calls = 0;
    const odd = withTransientRetry(async () => {
      calls++;
      throw new Error("Cannot query field foo");
    }, 1);
    await expect(odd("q", {})).rejects.toThrow(/foo/);
    expect(calls).toBe(1);
  });

  it("gives up after the one retry when the second attempt also fails", async () => {
    let calls = 0;
    const raw = withTransientRetry(async () => {
      calls++;
      throw new Error("fetch failed");
    }, 1);
    await expect(raw("q", {})).rejects.toThrow(/fetch failed/);
    expect(calls).toBe(2);
  });
});
