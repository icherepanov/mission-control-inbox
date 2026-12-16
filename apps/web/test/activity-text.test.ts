import { describe, expect, it } from "vitest";
import { activityLine, activitySentence, didWhat } from "../lib/activity-text";

const c = (o: Partial<{ email: number; linear: number; backlog: number; rule: number }>) => {
  const v = { email: 0, linear: 0, backlog: 0, rule: 0, ...o };
  return { ...v, total: v.email + v.linear + v.backlog + v.rule };
};

describe("activity text", () => {
  it("says what it did the way a person would", () => {
    expect(didWhat(c({ email: 12, linear: 9, backlog: 2 }))).toBe("cleared 12 emails and 9 Linear notifications, moved 2 tickets to Backlog");
    expect(didWhat(c({ email: 1 }))).toBe("cleared 1 email");
    expect(didWhat(c({ rule: 3 }))).toBe("ran 3 plans by itself");
  });
  it("one line over the list, with yesterday when there was any", () => {
    expect(activityLine({ today: c({ email: 21 }), yesterday: 41 })).toBe("Today I handled 21 for you · yesterday 41");
    expect(activityLine({ today: c({}), yesterday: 0 })).toBe("Nothing handled for you yet today");
    expect(activityLine(undefined)).toBe("");
  });
  it("a sentence for the empty screen, only when there is something to say", () => {
    expect(activitySentence({ today: c({ linear: 2 }), yesterday: 0 })).toBe("Today I cleared 2 Linear notifications.");
    expect(activitySentence({ today: c({}), yesterday: 5 })).toBe("");
  });
});
