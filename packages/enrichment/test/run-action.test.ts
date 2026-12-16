import { describe, expect, it } from "vitest";
import type { AiTaskKind, MemorySnapshot } from "@mission-control/core";
import { createEnricher, taskForKind } from "../src/index";
import { fakeGateway, fixtureText, loadBatchItems, testCfg } from "./helpers";
import replyFixture from "../fixtures/anthropic.run-action.reply.json";

const emptyMemory: MemorySnapshot = { facts: [] };

describe("runAction()", () => {
  it("uses the Slack reply spec for slack items", async () => {
    const [slackItem] = loadBatchItems();
    const { gateway, calls } = fakeGateway(fixtureText(replyFixture));
    const enricher = createEnricher(testCfg, gateway);

    const result = await enricher.runAction(slackItem, "reply", emptyMemory);

    expect(calls[0].system).toContain(
      "Write ONLY the reply text Alex can paste into Slack.",
    );
    expect(calls[0].system).toContain(
      "You act for Alex Montgomery, Head of Growth at Acme.",
    );
    expect(calls[0].system).toContain("Respond with plain text only, no JSON, no markdown fences.");
    expect(calls[0].system).not.toContain("{OWNER_FIRST}");
    expect(result).toBe(fixtureText(replyFixture).trim());
  });

  it("uses the email reply spec for non-slack items", async () => {
    const gmailItem = loadBatchItems()[1];
    const { gateway, calls } = fakeGateway("draft");
    const enricher = createEnricher(testCfg, gateway);

    await enricher.runAction(gmailItem, "reply", emptyMemory);

    expect(calls[0].system).toContain(
      "Write ONLY the reply text Alex can paste into an email.",
    );
  });

  it.each<[AiTaskKind, string]>([
    ["create_task", "Draft a Linear issue."],
    ["review", "Give a verdict in 3-5 sentences"],
    ["decide", "Lay out the decision in under 130 words"],
    ["approve", "what exactly Alex would be approving"],
    ["read", "state clearly whether anything needs Alex personally"],
  ])("uses the %s spec verbatim", async (kind, expected) => {
    const [item] = loadBatchItems();
    const { gateway, calls } = fakeGateway("out");
    const enricher = createEnricher(testCfg, gateway);

    await enricher.runAction(item, kind, emptyMemory);

    expect(calls[0].system).toContain(expected);
    expect(calls[0].system).not.toContain("{OWNER_FIRST}");
  });

  it("routes each kind to the right model task", async () => {
    expect(taskForKind("reply")).toBe("draft_reply");
    expect(taskForKind("create_task")).toBe("draft_reply");
    expect(taskForKind("decide")).toBe("decide");
    expect(taskForKind("review")).toBe("review");
    expect(taskForKind("approve")).toBe("review");
    expect(taskForKind("read")).toBe("review");

    const [item] = loadBatchItems();
    const { gateway, calls } = fakeGateway("out");
    const enricher = createEnricher(testCfg, gateway);
    await enricher.runAction(item, "reply", emptyMemory);
    await enricher.runAction(item, "decide", emptyMemory);
    await enricher.runAction(item, "read", emptyMemory);
    expect(calls.map((c) => c.task)).toEqual(["draft_reply", "decide", "review"]);
  });

  it("appends memory facts about the counterparty", async () => {
    const [item] = loadBatchItems();
    const ctx: MemorySnapshot = {
      facts: [
        { scope: "person", subject: "Dane Foley", text: "Dane likes a short list of options", ts: 1784000000000 },
        { scope: "deal", subject: "help center", text: "Freelance writer quote from May was $300 per article", ts: 1784000000001 },
      ],
    };
    const { gateway, calls } = fakeGateway("out");
    const enricher = createEnricher(testCfg, gateway);

    await enricher.runAction(item, "reply", ctx);

    expect(calls[0].system).toContain("Known context about this counterparty:");
    expect(calls[0].system).toContain("Dane likes a short list of options");
    expect(calls[0].system).toContain("Freelance writer quote from May was $300 per article");
  });

  it("omits the memory section when there are no facts", async () => {
    const [item] = loadBatchItems();
    const { gateway, calls } = fakeGateway("out");
    const enricher = createEnricher(testCfg, gateway);

    await enricher.runAction(item, "reply", emptyMemory);

    expect(calls[0].system).not.toContain("Known context about this counterparty:");
  });

  it("injects the style profile for reply drafts only", async () => {
    const [item] = loadBatchItems();
    const ctx: MemorySnapshot = {
      facts: [],
      styleProfile: "Short sentences. No greetings on Slack. Plain words.",
    };
    const { gateway, calls } = fakeGateway("out");
    const enricher = createEnricher(testCfg, gateway);

    await enricher.runAction(item, "reply", ctx);
    expect(calls[0].system).toContain("Match this writing style:");
    expect(calls[0].system).toContain("No greetings on Slack");

    await enricher.runAction(item, "read", ctx);
    expect(calls[1].system).not.toContain("Match this writing style:");
  });

  it("sends the single-item payload as the prompt", async () => {
    const [item] = loadBatchItems();
    const { gateway, calls } = fakeGateway("out");
    const enricher = createEnricher(testCfg, gateway);

    await enricher.runAction(item, "reply", emptyMemory);

    const payload = JSON.parse(calls[0].prompt) as { id: string; text: string };
    expect(payload.id).toBe(item.id);
    expect(payload.text).toContain("Dane Foley: should we hire a technical writer");
  });
});
