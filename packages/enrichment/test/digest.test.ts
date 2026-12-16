import { describe, expect, it } from "vitest";
import type { CanonicalItem } from "@mission-control/core";
import { buildItemPayload, createEnricher } from "../src/index";
import { fakeGateway, fixtureText, loadBatchItems, testCfg } from "./helpers";
import fencedFixture from "../fixtures/anthropic.digest-reply.fenced.json";

const emptyMemory = { facts: [] };

describe("digest() facts", () => {
  /* The card shows the line and these facts. Each fact is one short line,
   * never the line again, at most four (more read as noise), stripped of
   * stray markdown, and always written, so the re-brief backfill cannot loop. */
  it("keeps up to four short, distinct, plain facts that are not the line", async () => {
    const items = loadBatchItems();
    const reply = JSON.stringify([
      {
        id: "linear:GRO-148",
        gist: "Cory asks to approve a search tool for the help center.",
        line: "Approve Cory's $40/month search tool trial",
        facts: [
          "- Current search: **120 queries**, 9 answered",
          "Trial: $40/month for 2 months, $80 total",
          "Approve Cory's $40/month search tool trial",
          "Trial: $40/month for 2 months, $80 total",
          "Rory recommends closing GRO-131",
          "Due Tuesday",
          "A fifth fact",
          42,
          "A sixth fact",
          "A seventh fact",
          "An eighth fact",
        ],
        context: "",
        ask: "Approve or decline the trial",
        action: "decide",
        u: 2,
      },
    ]);
    const { gateway } = fakeGateway(reply);
    const [d] = (await createEnricher(testCfg, gateway).digest(items, emptyMemory)).filter((x) => x.id === "linear:GRO-148");
    expect(d!.facts).toEqual([
      "Current search: 120 queries, 9 answered",
      "Trial: $40/month for 2 months, $80 total",
      "Rory recommends closing GRO-131",
      "Due Tuesday",
    ]);
  });

  it("writes an empty list when the model gives none", async () => {
    const items = loadBatchItems();
    const reply = JSON.stringify([{ id: "linear:GRO-148", gist: "Receipt from Vercel.", ask: null, action: "read", u: 0 }]);
    const { gateway } = fakeGateway(reply);
    const [d] = (await createEnricher(testCfg, gateway).digest(items, emptyMemory)).filter((x) => x.id === "linear:GRO-148");
    expect(d!.facts).toEqual([]);
  });
});

describe("digest() corrections", () => {
  it("carries the owner's corrections into the brief prompt, newest first", async () => {
    const items = loadBatchItems();
    const { gateway, calls } = fakeGateway("[]");
    await createEnricher(testCfg, gateway).digest(items, { facts: [], corrections: ["Security reviews from Theo always need me", "Webinar invites are noise"] });
    const system = String(calls[0]?.system ?? "");
    expect(system).toContain("CORRECTIONS FROM");
    expect(system.indexOf("Security reviews from Theo")).toBeLessThan(system.indexOf("Webinar invites are noise"));
  });
  it("adds nothing without corrections", async () => {
    const { gateway, calls } = fakeGateway("[]");
    await createEnricher(testCfg, gateway).digest(loadBatchItems(), { facts: [] });
    expect(String(calls[0]?.system ?? "")).not.toContain("CORRECTIONS FROM");
  });
});

describe("digest() brief context", () => {
  it("captures and caps the context field", async () => {
    const items = loadBatchItems();
    const reply = JSON.stringify([
      {
        id: "linear:GRO-148",
        gist: "GRO-148 report export needs sign-off.",
        context: "x".repeat(1200),
        ask: "Sign off on the column names",
        action: "review",
        u: 2,
      },
    ]);
    const { gateway } = fakeGateway(reply);
    const digests = await createEnricher(testCfg, gateway).digest(items, emptyMemory);
    const d = digests.find((x) => x.id === "linear:GRO-148");
    // capped, and never mid-word: a runaway reply is trimmed with an ellipsis
    expect(d!.context.length).toBeLessThanOrEqual(901);
    expect(d!.context.endsWith("…")).toBe(true);
  });

  it("leaves a brief that fits untouched, and keeps whole sentences", async () => {
    const items = loadBatchItems();
    const prose =
      "Cory picked the hosted editor and shipped it. " +
      "The export now writes every row into the report. ".repeat(20);
    const { gateway } = fakeGateway(
      JSON.stringify([
        {
          id: "linear:GRO-148",
          gist: "GRO-148 shipped.",
          context: prose,
          ask: null,
          action: "read",
          u: 0,
        },
      ]),
    );
    const d = (await createEnricher(testCfg, gateway).digest(items, emptyMemory)).find(
      (x) => x.id === "linear:GRO-148",
    );
    // trimmed at a sentence end, so it never ends mid-word
    expect(d!.context).toMatch(/[.!?]$/);
    expect(d!.context.startsWith("Cory picked the hosted editor")).toBe(true);
  });
});

describe("digest()", () => {
  it("validates a sample reply: keeps valid entries, skips invalid and unknown-id ones", async () => {
    const items = loadBatchItems();
    const { gateway } = fakeGateway(fixtureText(fencedFixture));
    const enricher = createEnricher(testCfg, gateway);

    const digests = await enricher.digest(items, emptyMemory);

    // 4 entries in the reply: slack (valid), gmail (gist is a number -> skipped),
    // linear (valid after coercion), unknown id (skipped).
    expect(digests).toHaveLength(2);
    const ids = digests.map((d) => d.id);
    expect(ids).toContain("slack:C0EXAMPLE01:1752761000.123400");
    expect(ids).toContain("linear:GRO-148");
    expect(ids).not.toContain("gmail:thread-example-0001");
    expect(ids).not.toContain("slack:UNKNOWN-CHANNEL:999");
  });

  it("coerces out-of-range fields: gist sliced to 150, ask to 110, bad action -> read, u clamped to 0..3", async () => {
    const items = loadBatchItems();
    const { gateway } = fakeGateway(fixtureText(fencedFixture));
    const enricher = createEnricher(testCfg, gateway);

    const digests = await enricher.digest(items, emptyMemory);
    const linear = digests.find((d) => d.id === "linear:GRO-148");
    expect(linear).toBeDefined();
    expect(linear!.gist).toHaveLength(150); // the reply's gist is over 200 chars
    expect(linear!.ask!.length).toBeLessThanOrEqual(110);
    expect(linear!.action).toBe("read"); // reply said "escalate"
    expect(linear!.u).toBe(3); // reply said 7

    const slack = digests.find((d) => d.id === "slack:C0EXAMPLE01:1752761000.123400");
    // every brief now also carries a one-line headline and a type
    expect(slack?.line).toBeTruthy();
    expect(slack?.type).toBe("decision");
    expect(slack).toMatchObject({
      id: "slack:C0EXAMPLE01:1752761000.123400",
      gist: "Dane asks whether to hire a technical writer for the help center and wants a decision before Thursday.",
      ask: "Decide on hiring the technical writer before Thursday",
      context: "",
      action: "decide",
      u: 2,
    });
  });

  it("never throws on a partially-bad reply and returns [] for a hopeless one", async () => {
    const items = loadBatchItems();
    const { gateway } = fakeGateway("I refuse to answer in JSON today.");
    const enricher = createEnricher(testCfg, gateway);
    await expect(enricher.digest(items, emptyMemory)).resolves.toEqual([]);
  });

  it("substitutes owner config into the digest prompt and routes task=digest", async () => {
    const items = loadBatchItems();
    const { gateway, calls } = fakeGateway(fixtureText(fencedFixture));
    const enricher = createEnricher(testCfg, gateway);

    await enricher.digest(items, emptyMemory);

    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call.task).toBe("digest");
    // {OWNER_*} placeholders replaced with config values
    expect(call.system).toContain("Alex Montgomery");
    expect(call.system).toContain("Head of Growth");
    expect(call.system).toContain("Acme");
    expect(call.system).toContain("Dane=CEO, Felix, Jordan, Rory, Dana");
    expect(call.system).toContain("aimed at Alex");
    expect(call.system).not.toContain("{OWNER_");
    // data payload is a JSON array of item objects
    const payload = JSON.parse(call.prompt) as { id: string; title: string }[];
    expect(payload).toHaveLength(3);
    expect(payload.map((p) => p.id)).toEqual(items.map((i) => i.id));
    expect(payload[0].title).toBe("#help-center");
  });

  it("returns [] for an empty batch without calling the gateway", async () => {
    const { gateway, calls } = fakeGateway("[]");
    const enricher = createEnricher(testCfg, gateway);
    await expect(enricher.digest([], emptyMemory)).resolves.toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe("buildItemPayload (digest text building)", () => {
  it("prefers the transcript over the snippet and labels owner messages with the first name", () => {
    const [slackItem] = loadBatchItems();
    const payload = buildItemPayload(slackItem, "Alex");
    expect(payload.text).toContain("Dane Foley: should we hire a technical writer");
    expect(payload.text).toContain("Alex: let me read the open tickets first");
    expect(payload.text).not.toContain("Alex Montgomery: let me read");
    expect(payload.text).not.toBe(slackItem.body.snippet);
  });

  it("uses body.thread when there is no transcript", () => {
    const linearItem = loadBatchItems()[2];
    const payload = buildItemPayload(linearItem, "Alex");
    expect(payload.text).toContain("Jordan: the export columns were renamed");
    expect(payload.text).toContain("Felix: two customer reviews");
  });

  /* A Linear task is briefed from its whole discussion and description, not
   * the tail a message gets: cut that short, a long ticket loses what it is for. */
  it("gives a Linear task its whole discussion and description, a message only the tail", () => {
    const [slack, , linear] = loadBatchItems();
    const long = (item: CanonicalItem): CanonicalItem => ({
      ...item,
      body: {
        ...item.body,
        full: "goal ".repeat(1500),
        [item.source === "slack" ? "transcript" : "thread"]: Array.from({ length: 30 }, (_, i) => ({
          from: "Dane Foley",
          ts: 1784160000000 + i,
          text: `comment ${i} `.repeat(20),
        })),
      },
    });
    const issue = buildItemPayload(long({ ...linear!, sourceMeta: { ...linear!.sourceMeta, key: "GRO-148" } }), "Alex");
    expect(issue.text.length).toBeGreaterThan(5000);
    expect(issue.text.length).toBeLessThanOrEqual(6001);
    expect(issue.text).toContain("comment 29");
    expect(issue.extra_context.length).toBe(6000);
    const msg = buildItemPayload(long(slack!), "Alex");
    expect(msg.text.length).toBeLessThanOrEqual(1401);
  });

  /* The brief names each key decision with its date and who made it, so every
   * comment of a task carries its date. One long comment must not fill the
   * window, and the task's status rides along, because the discussion replaces
   * the snippet that carries it. */
  it("dates every comment of a Linear task, caps a long one, and sends the status", () => {
    const [slack, , linear] = loadBatchItems();
    const task: CanonicalItem = {
      ...linear!,
      sourceMeta: { ...linear!.sourceMeta, key: "GRO-152", status: "Done" },
      body: {
        ...linear!.body,
        thread: [
          { from: "Helen Ward", ts: Date.UTC(2026, 2, 2, 17, 59), text: "table ".repeat(700) },
          { from: "Jordan", ts: Date.UTC(2026, 2, 14, 11, 1), text: "Option B it is, we keep the short form." },
          { from: "Alex Montgomery", me: true, ts: Date.UTC(2026, 2, 14, 12, 0), text: "Agreed." },
        ],
      },
    };
    const p = buildItemPayload(task, "Alex");
    expect(p.text).toContain("[Mar 14] Jordan: Option B it is, we keep the short form.");
    expect(p.text).toContain("[Mar 14] Alex: Agreed.");
    expect(p.text.split("\n")[0]!.length).toBeLessThan(1260);
    expect(p.text.split("\n")[0]).toMatch(/^\[Mar 2\] Helen Ward: table .*…$/);
    expect(p.status).toBe("Done");
    // a message keeps its plain lines and has no status
    const msg = buildItemPayload(slack!, "Alex");
    expect(msg.text).not.toMatch(/^\[/);
    expect(msg.status).toBeUndefined();
  });

  it("falls back to the snippet when there is no conversation", () => {
    const gmailItem = loadBatchItems()[1];
    const payload = buildItemPayload(gmailItem, "Alex");
    expect(payload.text).toBe(gmailItem.body.snippet);
  });

  it("caps conversation text at 1400 chars", () => {
    const base = loadBatchItems()[0];
    const long: CanonicalItem = {
      ...base,
      body: {
        ...base.body,
        transcript: Array.from({ length: 40 }, (_, i) => ({
          from: "Dane Foley",
          ts: 1784160000000 + i,
          text: "a very long message about the table of contents in the help center ".repeat(3),
        })),
      },
    };
    const payload = buildItemPayload(long, "Alex");
    // capped at 1400 + a leading ellipsis, and it keeps the TAIL: the
    // newest messages carry the current state
    expect(payload.text).toHaveLength(1401);
    expect(payload.text.startsWith("…")).toBe(true);
    const lastLine = "Dane Foley: " + long.body.transcript![39].text;
    expect(payload.text.endsWith(lastLine.slice(-200))).toBe(true);
  });

  it("caps a long snippet at 1400 chars", () => {
    const base = loadBatchItems()[1];
    const long: CanonicalItem = {
      ...base,
      body: { snippet: "x".repeat(5000) },
    };
    const payload = buildItemPayload(long, "Alex");
    expect(payload.text).toHaveLength(1400);
  });

  it("builds extra_context from stripMd(body.full) capped at 3200 chars", () => {
    const gmailItem = loadBatchItems()[1];
    const payload = buildItemPayload(gmailItem, "Alex");
    expect(payload.extra_context.length).toBeGreaterThan(0);
    expect(payload.extra_context.length).toBeLessThanOrEqual(3200);
    // stripMd: links flattened to "label url",
    // whitespace collapsed to single spaces; ** and ## pass through.
    expect(payload.extra_context).not.toContain("](");
    expect(payload.extra_context).not.toContain("\n");
    expect(payload.extra_context).toContain(
      "how to export a report https://example.com/faq/export-report",
    );
    expect(payload.extra_context).toContain("June webinar report");
  });

  it("leaves extra_context empty when body.full is absent", () => {
    const slackItem = loadBatchItems()[0];
    expect(buildItemPayload(slackItem, "Alex").extra_context).toBe("");
  });
});

describe("digest: the one-line headline and the type", () => {
  it("keeps the model's line and type, and caps a runaway line at a word", async () => {
    const { createEnricher } = await import("../src/enricher");
    const { getInstanceConfig } = await import("@mission-control/config");
    const long = "Decide whether the help center stays with Jordan's team or gets a dedicated technical writer before the end of the day today";
    const gateway = {
      complete: async () =>
        JSON.stringify([
          { id: "a", gist: "Dane asked Alex to choose.", ask: "Choose", context: "", action: "decide", u: 3, line: "Decide: new writer or Jordan's team", type: "decision" },
          { id: "b", gist: "Jordan shipped the new pricing page.", ask: null, context: "", action: "read", u: 0, line: long, type: "bogus" },
          { id: "c", gist: "The Globex renewal moved to Closed Lost.", ask: null, context: "", action: "read", u: 0 },
        ]),
    };
    const items = ["a", "b", "c"].map((id) => ({
      id, userId: "u", source: "linear", kind: "issue_watch", title: id, from: { name: "X" }, ts: 1,
      body: { snippet: "" }, urls: { canonical: "https://x", related: [] }, sourceMeta: {}, contentHash: id,
    }));
    const out = await createEnricher(getInstanceConfig(), gateway).digest(items as never, { facts: [] });
    const by = Object.fromEntries(out.map((d) => [d.id, d]));
    expect(by.a).toMatchObject({ line: "Decide: new writer or Jordan's team", type: "decision" });
    // cut at a word, never mid-word, and the unknown type is inferred instead
    expect(by.b.line!.length).toBeLessThanOrEqual(91);
    expect(long.startsWith(by.b.line!.replace(/…$/, ""))).toBe(true);
    expect(by.b.type).toBe("notification");
    // no line from the model: the gist stands in, so the backfill never loops
    expect(by.c.line).toBe("The Globex renewal moved to Closed Lost.");
  });
});
