import { describe, expect, it } from "vitest";
import { memberFor, stageFor } from "../lib/assist";

/* A plan names a person and a stage in plain words; Linear wants its own ids.
 * Teams spell both their own way. */

describe("memberFor", () => {
  const members = [{ name: "Jordan Keller" }, { name: "Łukasz Nowak" }, { name: "花子" }, { name: "Max" }];

  it("finds a person by full name, first name or email", () => {
    expect(memberFor(members, "Jordan Keller")?.name).toBe("Jordan Keller");
    expect(memberFor(members, "jordan@acme.example")?.name).toBe("Jordan Keller");
    expect(memberFor(members, "Łukasz")?.name).toBe("Łukasz Nowak");
  });

  it("matches nobody rather than the wrong person", () => {
    // a name with no Latin letters must not reduce to "": "" starts every name
    expect(memberFor(members, "Robin")).toBeUndefined();
    expect(memberFor(members, "花子")?.name).toBe("花子");
    expect(memberFor(members, "123")).toBeUndefined();
    // whole words only: Max is not Maxine, and Maxine is not Max
    expect(memberFor(members, "Maxine")).toBeUndefined();
    expect(memberFor([{ name: "Maxine Reed" }], "Max")).toBeUndefined();
  });
});

describe("stageFor", () => {
  it("takes the usual name first", () => {
    const states = [{ name: "Icebox", type: "backlog" }, { name: "Backlog", type: "backlog" }, { name: "Todo", type: "unstarted" }];
    expect(stageFor(states, "Backlog")?.name).toBe("Backlog");
    expect(stageFor(states, "Todo")?.name).toBe("Todo");
  });

  it("falls back to the stage of that kind when the team renamed it", () => {
    const states = [{ name: "Icebox", type: "backlog" }, { name: "Ready", type: "unstarted" }, { name: "Doing", type: "started" }];
    expect(stageFor(states, "Backlog")?.name).toBe("Icebox");
    expect(stageFor(states, "Todo")?.name).toBe("Ready");
    expect(stageFor([{ name: "Doing", type: "started" }], "Todo")).toBeUndefined();
  });
});
