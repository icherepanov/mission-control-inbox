/* The decisions transport. Nothing here touches the network: the fetch is
 * injected, which is also how the exact request body is asserted: the body
 * is the contract with an alpha endpoint, so a silent change to it is the
 * failure mode worth a test. */

import { describe, expect, it, vi } from "vitest";
import { createDecisionClient, DecisionsUnavailableError } from "../src/decisions";

const ok = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

describe("request shape", () => {
  it("posts model, state and questions to the OpenRouter alpha endpoint with a bearer key", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(ok({ answers: { q: 0.8 } }));
    const client = createDecisionClient({ apiKey: "sk-or-test", fetchImpl });
    await client.decide({
      state: { ref: "i0", title: "hello" },
      questions: { q: { type: "noul", instructions: "Is this a greeting?" } },
    });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://openrouter.ai/api/alpha/decisions");
    expect(init.method).toBe("POST");
    expect(init.headers.authorization).toBe("Bearer sk-or-test");
    expect(JSON.parse(init.body)).toEqual({
      model: "~typesafe/jev-latest",
      state: { ref: "i0", title: "hello" },
      questions: { q: { type: "noul", instructions: "Is this a greeting?" } },
    });
  });

  it("sends the same body to TypeSafe directly when that path is chosen", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(ok({ answers: {} }));
    const client = createDecisionClient({
      apiKey: "ts-test",
      provider: "typesafe",
      model: "jev-1.13.0",
      fetchImpl,
    });
    await client.decide({ state: "x", questions: { q: { type: "noul", instructions: "?" } } });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.typesafe.ai/v1/systemone");
    expect(JSON.parse(init.body).model).toBe("jev-1.13.0");
  });

  it("honours an endpoint override, option first and environment second", async () => {
    // a fresh Response per call: a body can only be read once
    const fetchImpl = vi.fn((_url: string | Request | URL, _init?: RequestInit) =>
      Promise.resolve(ok({ answers: {} })),
    );
    await createDecisionClient({ apiKey: "k", fetchImpl, endpoint: "http://local/dec" }).decide({
      state: "x",
      questions: { q: { type: "noul", instructions: "?" } },
    });
    expect(fetchImpl.mock.calls[0][0]).toBe("http://local/dec");

    // the alpha path is documented as movable: this is the escape hatch that
    // needs no deploy
    process.env.DECISIONS_ENDPOINT = "http://env/dec";
    try {
      await createDecisionClient({ apiKey: "k", fetchImpl }).decide({
        state: "x",
        questions: { q: { type: "noul", instructions: "?" } },
      });
      expect(fetchImpl.mock.calls[1][0]).toBe("http://env/dec");
    } finally {
      delete process.env.DECISIONS_ENDPOINT;
    }
  });

  it("makes no call at all with nothing to ask", async () => {
    const fetchImpl = vi.fn();
    const client = createDecisionClient({ apiKey: "k", fetchImpl });
    expect(await client.decide({ state: "x", questions: {} })).toEqual({
      answers: {},
      model: "~typesafe/jev-latest",
      ms: 0,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("answer parsing", () => {
  it("accepts a bare probability and the object forms alike", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      ok({
        model: "jev-1.13",
        answers: { a: 0.91, b: { noul: 0.12 }, c: { value: 0.5 }, d: { probability: 0.33 } },
        usage: { input_tokens: 812, cost: 0.000034 },
      }),
    );
    const res = await createDecisionClient({ apiKey: "k", fetchImpl }).decide({
      state: "x",
      questions: { a: { type: "noul", instructions: "?" } },
    });
    expect(res.answers).toEqual({ a: 0.91, b: 0.12, c: 0.5, d: 0.33 });
    expect(res.model).toBe("jev-1.13");
    expect(res.inputTokens).toBe(812);
    expect(res.cost).toBeCloseTo(0.000034);
  });

  it("drops anything that is not a probability rather than passing it on", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      ok({ answers: { a: "high", b: 1.7, c: -0.2, d: null, e: 0.4 } }),
    );
    const res = await createDecisionClient({ apiKey: "k", fetchImpl }).decide({
      state: "x",
      questions: { a: { type: "noul", instructions: "?" } },
    });
    expect(res.answers).toEqual({ e: 0.4 });
  });
});

describe("failures are classified so the caller knows whether to retry", () => {
  const call = (res: Response | Error) => {
    const fetchImpl = vi.fn(res instanceof Error ? () => Promise.reject(res) : () => Promise.resolve(res));
    return createDecisionClient({ apiKey: "k", fetchImpl }).decide({
      state: "x",
      questions: { q: { type: "noul", instructions: "?" } },
    });
  };

  it("calls a rejected key a credential problem", async () => {
    await expect(call(new Response("no", { status: 401 }))).rejects.toMatchObject({
      name: "DecisionsUnavailableError",
      kind: "credential",
    });
  });

  it("calls a rate limit and a server error transient", async () => {
    await expect(call(new Response("slow down", { status: 429 }))).rejects.toMatchObject({ kind: "transient" });
    await expect(call(new Response("boom", { status: 529 }))).rejects.toMatchObject({ kind: "transient" });
  });

  it("calls a rejected body a request problem — retrying it changes nothing", async () => {
    await expect(call(new Response("bad question", { status: 422 }))).rejects.toMatchObject({ kind: "request" });
  });

  it("calls a dropped connection transient", async () => {
    await expect(call(new Error("fetch failed"))).rejects.toBeInstanceOf(DecisionsUnavailableError);
  });

  it("refuses a reply it cannot read", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response("not json", { status: 200 }));
    await expect(
      createDecisionClient({ apiKey: "k", fetchImpl }).decide({
        state: "x",
        questions: { q: { type: "noul", instructions: "?" } },
      }),
    ).rejects.toThrow(/did not parse/);
  });
});
