import { describe, expect, it } from "vitest";
import type { InstanceConfig } from "@mission-control/config";
import { distillStyleProfile } from "../src/learning";
import type { LLMGateway } from "../src/gateway";

const cfg = {
  owner: { name: "Alex Montgomery", firstName: "Alex", role: "Head of Growth", company: "Acme" },
  teamNames: "Dane, Felix, Dana, Rory",
} as unknown as InstanceConfig;

const examples = [
  { kind: "linear_comment", text: "Rory, please send them the new quote." },
  { kind: "slack_reply", text: "Looks good, publishing it after lunch." },
  { kind: "email_reply", text: "Works for me. Let's take Tuesday 2pm." },
];

describe("distillStyleProfile", () => {
  it("reads the profile from a fenced reply, sending only the owner's drafts", async () => {
    let prompt = "";
    const gw: LLMGateway = {
      complete: async (a) => {
        prompt = a.prompt;
        return "```json\n" + JSON.stringify({ styleProfile: "- Direct, no preamble\n- First names" }) + "\n```";
      },
    };
    expect(await distillStyleProfile(cfg, gw, examples)).toMatch(/Direct/);
    expect(JSON.parse(prompt)).toEqual({ examples });
  });

  it("returns empty on model garbage instead of throwing", async () => {
    const gw: LLMGateway = { complete: async () => "sorry, I can't do that" };
    expect(await distillStyleProfile(cfg, gw, examples)).toBe("");
  });

  it("does not call the model with fewer than three drafts", async () => {
    let called = false;
    const gw: LLMGateway = { complete: async () => ((called = true), "{}") };
    expect(await distillStyleProfile(cfg, gw, examples.slice(0, 2))).toBe("");
    expect(called).toBe(false);
  });
});
