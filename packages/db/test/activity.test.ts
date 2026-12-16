import { describe, expect, it } from "vitest";
import { classifyClose, whyWords } from "../src/activity";

describe("classifyClose", () => {
  it("names the assistant for its own clears, moves and plans", () => {
    expect(classifyClose("external", { evidence: "auto: routine notification (auto-read)" })).toEqual({ by: "assistant", why: "routine notification (auto-read)" });
    expect(classifyClose("external", { evidence: "moved to Backlog: subtask" }).by).toBe("assistant");
    expect(classifyClose("done", { evidence: "assistant: nothing-pending:gmail" }).by).toBe("assistant");
  });
  it("names the owner for what they did, here or in the source", () => {
    expect(classifyClose("done", {}).by).toBe("you");
    expect(classifyClose("irrelevant", { muteKey: "gmail|x" }).by).toBe("you");
    expect(classifyClose("done", { evidence: "handled by you in the source" }).by).toBe("you");
  });
  it("names the source for what finished there", () => {
    expect(classifyClose("external", { evidence: "conversation read in Slack" })).toEqual({ by: "source", why: "conversation read in Slack" });
  });
});

describe("whyWords", () => {
  it("says every clearing rule in plain words, never as code", () => {
    expect(whyWords("bot_actor")).toBe("a bot's update");
    expect(whyWords("noise_type:reaction")).toBe("a reaction");
    expect(whyWords("noise_type:somethingnew")).toBe("routine notification");
    expect(whyWords("model_nothing_pending")).toBe("read it, nothing pending");
    expect(whyWords("some_new_rule")).toBe("some new rule");
  });
});
