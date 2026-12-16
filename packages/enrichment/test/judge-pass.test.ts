/* The judge pass: batching, the questions it asks, and what it does with a
 * half-answer. The client is a stub: this is about the pass, not the wire. */

import { describe, expect, it, vi } from "vitest";
import type { CanonicalItem } from "@mission-control/core";
import type { DecisionClient, DecisionRequest } from "../src/decisions";
import { DecisionsUnavailableError } from "../src/decisions";
import { judgeItems, JUDGE_BATCH } from "../src/judge";

const NOW = Date.parse("2026-09-18T12:00:00Z");

function item(n: number, partial: Partial<CanonicalItem> = {}): CanonicalItem {
  return {
    id: `gmail:${n}`,
    userId: "u1",
    source: "gmail",
    kind: "thread",
    title: `subject ${n}`,
    from: { name: "Globex Billing", email: "billing@globex.example" },
    ts: NOW - 3600_000,
    body: { snippet: "some text" },
    urls: { canonical: "https://example.com", related: [] },
    sourceMeta: {},
    contentHash: `h${n}`,
    ...partial,
  } as CanonicalItem;
}

/** Answers every question with the given probability per question id prefix. */
function stub(
  byPrefix: Record<string, number>,
  opts: { calls?: DecisionRequest[]; fail?: Error } = {},
): DecisionClient {
  return {
    model: "jev-test",
    provider: "openrouter",
    decide: vi.fn(async (req: DecisionRequest) => {
      opts.calls?.push(req);
      if (opts.fail) throw opts.fail;
      const answers: Record<string, number> = {};
      for (const id of Object.keys(req.questions)) {
        const prefix = id.split("_")[0];
        if (prefix in byPrefix) answers[id] = byPrefix[prefix];
      }
      return { answers, model: "jev-test", ms: 12, cost: 0.00001 };
    }),
  };
}

const ROUTINE = { owner: 0.02, pending: 0.97, routine: 0.96, sensitive: 0.01, today: 0.02 };
const URGENT = { owner: 0.95, pending: 0.03, routine: 0.02, sensitive: 0.2, today: 0.92 };

describe("what it asks", () => {
  it("packs a batch into one call: every item in the state, five questions each", async () => {
    const calls: DecisionRequest[] = [];
    const items = [item(1), item(2), item(3)];
    await judgeItems(items, stub(ROUTINE, { calls }), { ownerFirst: "Alex", now: NOW });

    expect(calls).toHaveLength(1);
    const state = calls[0].state as { ref: string; title: string; hours_old: number }[];
    expect(state.map((e) => e.ref)).toEqual(["i0", "i1", "i2"]);
    expect(Object.keys(calls[0].questions)).toHaveLength(15);
    // age is handed over as a number: date arithmetic is a documented weakness
    expect(state[0].hours_old).toBe(1);
    // every question names the one entry it is about, and the owner by name
    const owner = calls[0].questions["owner_i1"];
    expect(owner.type).toBe("noul");
    expect(owner.instructions).toContain('"ref" field is "i1"');
    expect(owner.instructions).toContain("Alex");
  });

  it("splits a long list into batches and can be capped mid-list", async () => {
    const calls: DecisionRequest[] = [];
    const items = Array.from({ length: JUDGE_BATCH * 3 }, (_, i) => item(i));
    const res = await judgeItems(items, stub(ROUTINE, { calls }), {
      ownerFirst: "Alex",
      now: NOW,
      maxCalls: 2,
    });
    expect(calls).toHaveLength(2);
    expect(res.signals.size).toBe(JUDGE_BATCH * 2);
    expect(res.error).toMatch(/budget/);
    expect(res.cost).toBeCloseTo(0.00002);
  });
});

describe("what it makes of the answers", () => {
  it("turns a confident routine answer into a nothing-pending signal set", async () => {
    const res = await judgeItems([item(1)], stub(ROUTINE), { ownerFirst: "Alex", now: NOW });
    const s = res.signals.get("gmail:1")!;
    expect(s).toMatchObject({ hash: "h1", u: 0, needsOwner: 0.02, nothingPending: 0.97 });
    expect(s.uConf).toBeGreaterThan(0.9);
    expect(s.model).toBe("jev-test");
  });

  it("turns a confident urgent answer into the top level", async () => {
    const res = await judgeItems([item(2)], stub(URGENT), { ownerFirst: "Alex", now: NOW });
    expect(res.signals.get("gmail:2")).toMatchObject({ u: 3 });
  });

  it("reports no confidence when the model hesitates", async () => {
    const res = await judgeItems(
      [item(3)],
      stub({ owner: 0.5, pending: 0.5, routine: 0.5, sensitive: 0.5, today: 0.5 }),
      { ownerFirst: "Alex", now: NOW },
    );
    expect(res.signals.get("gmail:3")!.uConf).toBe(0);
  });

  it("stores nothing for an item that came back half-answered", async () => {
    // no `today` answer: a threshold on a default value is a guess
    const res = await judgeItems(
      [item(4)],
      stub({ owner: 0.1, pending: 0.9, routine: 0.9, sensitive: 0.1 }),
      { ownerFirst: "Alex", now: NOW },
    );
    expect(res.signals.size).toBe(0);
  });
});

describe("failures never reach the caller", () => {
  it("gives back what it has and names the error", async () => {
    const res = await judgeItems([item(1)], stub(ROUTINE, { fail: new Error("socket hung up") }), {
      ownerFirst: "Alex",
      now: NOW,
    });
    expect(res.signals.size).toBe(0);
    expect(res.error).toMatch(/socket hung up/);
  });

  it("stops the whole pass on a rejected key instead of buying more 401s", async () => {
    const calls: DecisionRequest[] = [];
    const items = Array.from({ length: JUDGE_BATCH * 3 }, (_, i) => item(i));
    const res = await judgeItems(
      items,
      stub(ROUTINE, { calls, fail: new DecisionsUnavailableError("decisions 401", "credential") }),
      { ownerFirst: "Alex", now: NOW },
    );
    expect(calls).toHaveLength(1);
    expect(res.error).toMatch(/401/);
  });

  it("keeps going past a rate limit on one batch", async () => {
    let n = 0;
    const client: DecisionClient = {
      model: "jev-test",
      provider: "openrouter",
      decide: vi.fn(async (req: DecisionRequest) => {
        if (n++ === 0) throw new DecisionsUnavailableError("decisions 429", "transient");
        const answers: Record<string, number> = {};
        for (const id of Object.keys(req.questions)) {
          answers[id] = ROUTINE[id.split("_")[0] as keyof typeof ROUTINE];
        }
        return { answers, model: "jev-test", ms: 10 };
      }),
    };
    const items = Array.from({ length: JUDGE_BATCH * 2 }, (_, i) => item(i));
    const res = await judgeItems(items, client, { ownerFirst: "Alex", now: NOW });
    expect(res.signals.size).toBe(JUDGE_BATCH);
  });
});
