/* The judge's setup resolution, pure: mode, route and whether a call can be
 * made at all. The default matters most — a deploy of this feature must
 * change nothing until somebody chooses it. */

import { describe, expect, it } from "vitest";
import { judgeSetup, type AiRoutingSetting } from "../src/connections";

const routing = (over: Partial<AiRoutingSetting> = {}): AiRoutingSetting => ({
  provider: "openai",
  ...over,
});

describe("judgeSetup", () => {
  it("is off by default, with no judge block saved at all", () => {
    const s = judgeSetup(routing(), { openrouterKey: "sk-or" });
    expect(s.mode).toBe("off");
    expect(s.available).toBe(false);
  });

  it("needs both a mode and a key to be callable", () => {
    expect(judgeSetup(routing({ judge: { mode: "on" } }), {}).available).toBe(false);
    expect(
      judgeSetup(routing({ judge: { mode: "on" } }), { openrouterKey: "sk-or" }).available,
    ).toBe(true);
    expect(
      judgeSetup(routing({ judge: { mode: "shadow" } }), { openrouterKey: "sk-or" }).available,
    ).toBe(true);
  });

  it("routes through OpenRouter with the alpha model id unless told otherwise", () => {
    const s = judgeSetup(routing({ judge: { mode: "on" } }), { openrouterKey: "sk-or" });
    expect(s.route).toEqual({ provider: "openrouter", model: "~typesafe/jev-latest" });
    expect(s.key).toBe("sk-or");
  });

  it("takes the direct TypeSafe path with its own key and model", () => {
    const s = judgeSetup(
      routing({ judge: { mode: "on", provider: "typesafe", model: "jev-1.13.0" } }),
      { openrouterKey: "sk-or", typesafeKey: "ts-key" },
    );
    expect(s.route).toEqual({ provider: "typesafe", model: "jev-1.13.0" });
    expect(s.key).toBe("ts-key");
  });

  it("does not borrow the other path's key", () => {
    const s = judgeSetup(routing({ judge: { mode: "on", provider: "typesafe" } }), {
      openrouterKey: "sk-or",
    });
    expect(s.available).toBe(false);
    expect(s.key).toBeUndefined();
  });

  it("falls back to the default model when the saved one is blank", () => {
    expect(
      judgeSetup(routing({ judge: { mode: "on", model: "  " } }), { openrouterKey: "k" }).route
        .model,
    ).toBe("~typesafe/jev-latest");
  });

  it("treats an unknown stored mode as off", () => {
    const s = judgeSetup(
      routing({ judge: { mode: "maybe" as unknown as "on" } }),
      { openrouterKey: "k" },
    );
    expect(s.mode).toBe("off");
  });
});
