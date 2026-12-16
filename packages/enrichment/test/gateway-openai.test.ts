import { afterEach, describe, expect, it } from "vitest";
import { routesForProfile } from "@mission-control/config";
import { createAiSdkGateway, EnricherUnavailableError } from "../src/index";

const ORIGINAL_OPENAI = process.env.OPENAI_API_KEY;
const ORIGINAL_ANTHROPIC = process.env.ANTHROPIC_API_KEY;

afterEach(() => {
  if (ORIGINAL_OPENAI === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = ORIGINAL_OPENAI;
  if (ORIGINAL_ANTHROPIC === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = ORIGINAL_ANTHROPIC;
});

describe("createAiSdkGateway — openai routing", () => {
  it("openai-routed task without OPENAI_API_KEY throws a provider-specific error (no network call)", async () => {
    delete process.env.OPENAI_API_KEY;
    const gateway = createAiSdkGateway({ routes: routesForProfile("openai") });
    await expect(
      gateway.complete({ system: "s", prompt: "p", task: "digest" }),
    ).rejects.toMatchObject({
      name: "EnricherUnavailableError",
      message: expect.stringContaining("OPENAI_API_KEY"),
    });
  });

  it("openai routes ignore the anthropic key entirely", async () => {
    delete process.env.OPENAI_API_KEY;
    process.env.ANTHROPIC_API_KEY = "sk-ant-fake";
    const gateway = createAiSdkGateway({ routes: routesForProfile("openai") });
    await expect(
      gateway.complete({ system: "s", prompt: "p", task: "draft_reply" }),
    ).rejects.toBeInstanceOf(EnricherUnavailableError);
  });

  it("routesForProfile applies per-task model overrides", () => {
    const routes = routesForProfile("openai", { digest: "gpt-5.1-nano" });
    expect(routes.digest).toEqual({ provider: "openai", model: "gpt-5.1-nano" });
    expect(routes.draft_reply.provider).toBe("openai");
  });

  it("default profile still requires the anthropic key", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENAI_API_KEY;
    const gateway = createAiSdkGateway({ routes: routesForProfile("anthropic") });
    await expect(
      gateway.complete({ system: "s", prompt: "p", task: "digest" }),
    ).rejects.toBeInstanceOf(EnricherUnavailableError);
  });
});
