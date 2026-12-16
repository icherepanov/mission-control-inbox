import { describe, expect, it } from "vitest";
import type { AdapterContext } from "@mission-control/core";
import { createLinearSource } from "../src/index";

const ctx: AdapterContext = {
  userId: "alex@acme.example",
  config: {
    owner: { email: "alex@acme.example", name: "Alex", firstName: "Alex" },
    linear: { triageTeam: "GRO", triageStatus: "Triage", lookbackDays: 7 },
    slack: { lookbackDays: 3 },
    freshHours: 24,
  },
  credentials: { apiKey: "lin_test" },
};

/* The app builds its Linear source here, behind a lazy wrapper. A method the
 * wrapper forgets to pass on is a feature that silently never runs. */
describe("createLinearSource", () => {
  it("passes the optional methods on", () => {
    const source = createLinearSource(ctx);
    expect(source.checkHandled).toBeTypeOf("function");
    expect(source.drainInbox).toBeTypeOf("function");
  });

  it("drains nothing until the person switched auto-clear on", async () => {
    expect(await createLinearSource(ctx).drainInbox!(["n1"])).toBe(0);
  });
});
