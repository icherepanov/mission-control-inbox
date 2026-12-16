/* The whole task on the card, the way Linear shows it: every comment in
 * order with its thread, and the changes in words. */
import { describe, expect, it } from "vitest";
import { historyLine, issueDetailOf } from "../src/reads";

const t = (h: number) => new Date(Date.UTC(2026, 9, 20, h)).toISOString();

describe("issueDetailOf", () => {
  const detail = issueDetailOf(
    {
      description: "## Goal\nShip the new signup form",
      comments: {
        nodes: [
          { id: "c3", body: "Agreed, it goes out on Monday", createdAt: t(12), parent: { id: "c1" }, user: { name: "Jordan", email: "jordan@acme.example" } },
          { id: "c1", body: "@alex which step comes first?", createdAt: t(9), user: { name: "Dane Foley", email: "dane@acme.example" } },
          { id: "c2", body: "The team name. ![shot](https://uploads.linear.app/a/b.png)", createdAt: t(10), user: { name: "Alex", email: "alex@acme.example" } },
          { id: "c4", body: "## Weekly summary", createdAt: t(13), botActor: { name: "Summary Bot" } },
          { id: "c5", body: "   ", createdAt: t(14), user: { name: "Dane Foley" } },
        ],
      },
      history: {
        nodes: [
          { createdAt: t(11), actor: { name: "Dane Foley" }, fromState: { name: "Triage" }, toState: { name: "Todo" }, fromAssignee: null, toAssignee: { displayName: "jordan" } },
          { createdAt: t(8), actor: { name: "Dane Foley" }, fromPriority: 0, toPriority: 2 },
        ],
      },
      children: { nodes: [{ identifier: "GRO-2", title: "Copy", url: "https://linear.app/x/GRO-2", state: { name: "Done" } }] },
      attachments: { nodes: [{ title: "PR", url: "https://github.com/x/1" }] },
    },
    "alex@acme.example",
  );

  it("keeps every comment, oldest first, with its thread and its markdown", () => {
    expect(detail.comments.map((c) => c.id)).toEqual(["c1", "c2", "c3", "c4"]);
    expect(detail.comments[2]).toMatchObject({ id: "c3", parentId: "c1", from: "Jordan" });
    expect(detail.comments[1]).toMatchObject({ me: true, md: "The team name. ![shot](https://uploads.linear.app/a/b.png)" });
    expect(detail.comments[1]!.images).toEqual(["https://uploads.linear.app/a/b.png"]);
  });
  it("names a bot by its bot name and drops empty comments", () => {
    expect(detail.comments[3]!.from).toBe("Summary Bot");
    expect(detail.comments.find((c) => c.id === "c5")).toBeUndefined();
  });
  it("says the changes in words, oldest first", () => {
    expect(detail.events!.map((e) => `${e.by} ${e.text}`)).toEqual([
      "Dane Foley set priority to High",
      "Dane Foley moved it to Todo, assigned it to jordan",
    ]);
  });
  it("carries sub-issues, attachments and the raw description", () => {
    expect(detail.children).toEqual([{ identifier: "GRO-2", title: "Copy", url: "https://linear.app/x/GRO-2", state: "Done" }]);
    expect(detail.attachments).toEqual([{ title: "PR", url: "https://github.com/x/1" }]);
    expect(detail.description).toBe("## Goal\nShip the new signup form");
  });
});

describe("historyLine", () => {
  it("skips a change with nothing to read in it", () => {
    expect(historyLine({ createdAt: t(1), actor: { name: "Dane" } })).toBeNull();
  });
  it("reads an unassignment and a rename", () => {
    expect(historyLine({ createdAt: t(1), actor: { name: "Dane" }, fromAssignee: { name: "Max" }, toAssignee: null })?.text).toBe("unassigned it");
    expect(historyLine({ createdAt: t(1), botActor: { name: "Zapier" }, fromTitle: "a", toTitle: "b" })).toMatchObject({ by: "Zapier", text: 'renamed it to "b"' });
  });
});
