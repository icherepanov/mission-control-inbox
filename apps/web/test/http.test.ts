/* serverError is the catch-all at the bottom of a route. A guard that throws
 * a Response on purpose (AI not set up → 503 with `unavailable: true`) must
 * come out as itself, not as a generic 500. */

import { describe, expect, it, vi } from "vitest";
import { serverError } from "../lib/http";

describe("serverError", () => {
  it("passes a thrown guard Response through untouched", async () => {
    const guard = Response.json({ error: "AI unavailable", unavailable: true }, { status: 503 });
    const res = serverError(guard, "ai/tune");
    expect(res).toBe(guard);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "AI unavailable", unavailable: true });
  });

  it("turns a real failure into one safe sentence and logs the detail", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = serverError(new Error("401 Incorrect API key sk-..."), "ai/tune");
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string };
    expect(body.error).not.toContain("sk-");
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});
