import { afterEach, describe, expect, it } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import {
  createAiSdkGateway,
  createAiSdkGatewayWithClient,
  EnricherUnavailableError,
} from "../src/index";
import { fixtureText } from "./helpers";
import unfencedFixture from "../fixtures/anthropic.digest-reply.unfenced.json";
import replyFixture from "../fixtures/anthropic.run-action.reply.json";

const ORIGINAL_KEY = process.env.ANTHROPIC_API_KEY;

afterEach(() => {
  if (ORIGINAL_KEY === undefined) {
    delete process.env.ANTHROPIC_API_KEY;
  } else {
    process.env.ANTHROPIC_API_KEY = ORIGINAL_KEY;
  }
});

describe("createAiSdkGateway", () => {
  it("throws EnricherUnavailableError when ANTHROPIC_API_KEY is missing (no network call)", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const gateway = createAiSdkGateway();
    await expect(
      gateway.complete({ system: "s", prompt: "p", task: "digest" }),
    ).rejects.toBeInstanceOf(EnricherUnavailableError);
  });

  it("names the error for upstream handling", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const gateway = createAiSdkGateway();
    await expect(
      gateway.complete({ system: "s", prompt: "p", task: "draft_reply" }),
    ).rejects.toMatchObject({ name: "EnricherUnavailableError" });
  });
});

/** Fake SDK client: model id → MockLanguageModelV4 replaying a sample
 * Anthropic reply. Records every model it was asked for. */
function fakeClient(text: string) {
  const requestedModels: string[] = [];
  const models: MockLanguageModelV4[] = [];
  const client = (modelId: string) => {
    requestedModels.push(modelId);
    const model = new MockLanguageModelV4({
      provider: "anthropic.messages",
      modelId,
      doGenerate: {
        content: [{ type: "text", text }],
        finishReason: { unified: "stop", raw: "end_turn" },
        usage: {
          inputTokens: { total: 2095, noCache: 2095, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 441, text: 441, reasoning: 0 },
        },
        warnings: [],
      },
    });
    models.push(model);
    return model;
  };
  return { client, requestedModels, models };
}

describe("createAiSdkGatewayWithClient (contract, injected fake SDK client)", () => {
  it("routes each task to the model from models.config via routeFor", async () => {
    const { client, requestedModels } = fakeClient(fixtureText(unfencedFixture));
    const gateway = createAiSdkGatewayWithClient(client);

    await gateway.complete({ system: "s", prompt: "p", task: "digest" });
    await gateway.complete({ system: "s", prompt: "p", task: "draft_reply" });
    await gateway.complete({ system: "s", prompt: "p", task: "review" });
    await gateway.complete({ system: "s", prompt: "p", task: "decide" });

    expect(requestedModels).toEqual([
      "claude-haiku-4-5",
      "claude-sonnet-5",
      "claude-sonnet-5",
      "claude-sonnet-5",
    ]);
  });

  it("returns the assistant text unchanged", async () => {
    const { client } = fakeClient(fixtureText(replyFixture));
    const gateway = createAiSdkGatewayWithClient(client);
    const text = await gateway.complete({ system: "s", prompt: "p", task: "draft_reply" });
    expect(text).toBe(fixtureText(replyFixture));
  });

  it("passes system and prompt through to the model call", async () => {
    const { client, models } = fakeClient(fixtureText(unfencedFixture));
    const gateway = createAiSdkGatewayWithClient(client);
    await gateway.complete({
      system: "You triage notifications for Alex Montgomery",
      prompt: '[{"id":"slack:C0EXAMPLE01:1752761000.123400"}]',
      task: "digest",
    });

    expect(models).toHaveLength(1);
    const calls = models[0].doGenerateCalls;
    expect(calls).toHaveLength(1);
    const serialized = JSON.stringify(calls[0].prompt);
    expect(serialized).toContain("You triage notifications for Alex Montgomery");
    expect(serialized).toContain("slack:C0EXAMPLE01:1752761000.123400");
  });
});
