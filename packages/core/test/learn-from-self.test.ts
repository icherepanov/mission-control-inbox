import { describe, expect, it } from "vitest";
import { issueDrifted, learnFromSelf, observedLesson } from "../src/policy/propose";

/* The owner opened the ticket, did it another way, came back. The app reads the
 * ticket and learns from the difference instead of asking for a reason. */
describe("learnFromSelf", () => {
  const jordan = ["Jordan Bennett", "jordan", "jordan@acme.example"];
  it("the same routing is a yes", () => {
    expect(learnFromSelf({ kind: "route", assignee: "jordan@acme.example", state: "Todo" }, { state: "Todo", stateType: "unstarted", assignee: jordan })).toMatchObject({ verdict: "accept" });
  });
  it("another owner or stage is an edit that says what the owner chose", () => {
    const o = learnFromSelf({ kind: "route", assignee: "Rory Lane", state: "Todo" }, { state: "Backlog", stateType: "backlog", assignee: jordan, priority: 2 });
    expect(o).toMatchObject({ verdict: "edit", reason: "Done myself", final: { state: "Backlog", assignee: "Jordan Bennett", priority: 2 } });
  });
  it("Backlog as planned is a yes; routing it instead is an edit", () => {
    expect(learnFromSelf({ kind: "backlog" }, { state: "Icebox", stateType: "backlog" }).verdict).toBe("accept");
    expect(learnFromSelf({ kind: "backlog" }, { state: "Todo", stateType: "unstarted", assignee: jordan }).verdict).toBe("edit");
  });
  it("closing it when the plan was to route it is a no", () => {
    expect(learnFromSelf({ kind: "route", assignee: "Rory Lane" }, { state: "Done", stateType: "completed" })).toMatchObject({ verdict: "reject", final: { state: "Done" } });
  });
  it("handling a card the plan would have cleared means it needed the owner", () => {
    expect(learnFromSelf({ kind: "clear" })).toMatchObject({ verdict: "reject", reason: "Needs me" });
  });
});

describe("issueDrifted", () => {
  const seen = { status: "Triage", assignee: "", priority: 0 };
  it("is quiet while nobody touched the ticket", () => {
    expect(issueDrifted(seen, { state: "Triage", stateType: "triage", assignee: [], priority: 0 })).toBe(false);
  });
  it("notices a new owner, stage or priority", () => {
    expect(issueDrifted(seen, { state: "Triage", assignee: ["Jordan"], priority: 0 })).toBe(true);
    expect(issueDrifted(seen, { state: "Backlog", assignee: [], priority: 0 })).toBe(true);
    expect(issueDrifted(seen, { state: "Triage", assignee: [], priority: 2 })).toBe(true);
  });
});

/* The owner handled it in the source and the sync closed the card: the evidence
 * the sweep left is the answer to the plan. */
describe("observedLesson", () => {
  const route = { bucket: "approve" as const, action: { kind: "route" as const, assignee: "jordan" } };
  const clear = { bucket: "approve" as const, action: { kind: "clear" as const } };
  const mine = { bucket: "me" as const, action: { kind: "reply" as const } };
  it("a reply on the owner's own card says the card was right", () => {
    expect(observedLesson("owner replied in thread", mine, false)).toBe("accept");
    expect(observedLesson("owner updated in Linear", mine, true)).toBe("accept");
  });
  it("a reply on a card the plan would have cleared says it needed the owner", () => {
    expect(observedLesson("owner replied", clear, false)).toBe("needs-me");
    expect(observedLesson("owner replied in thread", clear, false)).toBe("needs-me");
  });
  it("the owner's ticket edit on a Linear plan is read off the ticket", () => {
    expect(observedLesson("owner updated in Linear", route, true)).toBe("read-ticket");
    expect(observedLesson("owner updated in Linear", { bucket: "approve", action: { kind: "backlog" } }, true)).toBe("read-ticket");
  });
  /* A card often closes as read right after the owner replied at the source,
   * with no "owner replied" event. */
  it("a card closed as read whose newest message is the owner's counts as an answer", () => {
    expect(observedLesson("thread read in Slack", mine, false, true)).toBe("accept");
    expect(observedLesson("conversation read in Slack", clear, false, true)).toBe("needs-me");
    // the owner's comment on a ticket the plan would route: compare the ticket with the plan
    expect(observedLesson("notification read in Linear", route, true, true)).toBe("read-ticket");
    expect(observedLesson("owner commented in Linear", route, true)).toBe("read-ticket");
    expect(observedLesson("thread read in Slack", clear, false, false)).toBeNull();
  });
  it("the assistant's own closes never count, even after the owner's reply", () => {
    expect(observedLesson("auto: routine notification (auto-read)", clear, false, true)).toBeNull();
    expect(observedLesson("assistant: Route GRO-1 to Max", route, true, true)).toBeNull();
    expect(observedLesson("moved to Backlog: no priority set yet", route, true, true)).toBeNull();
  });
  it("a read, someone else, or an edit with nothing to compare teaches nothing", () => {
    expect(observedLesson("owner read the Linear notification", route, true)).toBeNull();
    expect(observedLesson("thread read in Slack", clear, false)).toBeNull();
    expect(observedLesson("handled in Gmail (no longer pending there)", clear, false)).toBeNull();
    expect(observedLesson("owner updated in Linear", clear, true)).toBeNull();
    expect(observedLesson("", mine, false)).toBeNull();
  });
});
