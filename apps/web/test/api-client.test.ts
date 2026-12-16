/* The browser's single path to this app's API: the route's own error
 * sentence reaches the toast, and a failure without one still says
 * something a person can act on. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../lib/api-client";

const reply = (status: number, body: unknown) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

afterEach(() => vi.unstubAllGlobals());

describe("api", () => {
  it("POSTs JSON when there is a body, and returns the parsed reply", async () => {
    const fetchMock = vi.fn().mockResolvedValue(reply(200, { to: "a@b.c" }));
    vi.stubGlobal("fetch", fetchMock);
    const j = await api<{ to: string }>("/api/gmail/send", { body: { itemId: "x" } });
    expect(j.to).toBe("a@b.c");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/gmail/send");
    expect(init.method).toBe("POST");
    expect(init.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(init.body)).toEqual({ itemId: "x" });
  });

  it("GETs with no body and no content-type", async () => {
    const fetchMock = vi.fn().mockResolvedValue(reply(200, {}));
    vi.stubGlobal("fetch", fetchMock);
    await api("/api/workspace");
    expect(fetchMock.mock.calls[0][1]).toEqual({ method: "GET" });
  });

  it("throws the route's own sentence", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply(400, { error: "That doesn't look like a Linear key" })));
    await expect(api("/x", { body: {}, fallback: "Save failed" })).rejects.toMatchObject({
      name: "ApiError",
      message: "That doesn't look like a Linear key",
      status: 400,
    });
  });

  it("falls back when the failure carries no sentence, or is not JSON at all", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply(500, "<html>Internal error</html>")));
    await expect(api("/x", { body: {}, fallback: "Send failed" })).rejects.toThrow("Send failed");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply(500, {})));
    const err = await api("/x", { body: {} }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).message).toBe("HTTP 500");
  });

  it("says a gateway timeout took too long, whatever the call", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply(504, "")));
    await expect(api("/x", { body: {}, fallback: "Send failed" })).rejects.toThrow(/took too long/);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply(502, "<html>Bad gateway</html>")));
    await expect(api("/x", { body: {} })).rejects.toThrow(/took too long/);
  });

  it("an empty success is an empty object", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 200 })));
    await expect(api("/x")).resolves.toEqual({});
  });
});
