/* The deadline strip counts calendar days in the viewer's zone, so a task due today
 * says "Due today" all day, and a day late says "Overdue by 1 day". */
import { describe, expect, it } from "vitest";
import { dueBadge } from "../lib/due";

// Fri Oct 30 2026, 09:00 local
const NOW = new Date(2026, 9, 30, 9, 0, 0).getTime();

describe("dueBadge", () => {
  it("counts calendar days, not hours left", () => {
    expect(dueBadge("2026-10-30", "started", NOW)).toEqual({ tone: "crit", when: "Due today", date: "Fri, Oct 30" });
    expect(dueBadge("2026-10-31", "started", NOW)?.when).toBe("Due tomorrow");
    expect(dueBadge("2026-10-29", "started", NOW)?.when).toBe("Overdue by 1 day");
    expect(dueBadge("2026-10-25", "started", NOW)?.when).toBe("Overdue by 5 days");
    expect(dueBadge("2026-11-04", "started", NOW)?.when).toBe("Due in 5 days");
  });

  it("is red when overdue or today, amber for the next three days, plain after", () => {
    expect(dueBadge("2026-10-29", "started", NOW)?.tone).toBe("crit");
    expect(dueBadge("2026-10-30", "started", NOW)?.tone).toBe("crit");
    expect(dueBadge("2026-11-02", "started", NOW)?.tone).toBe("warn");
    expect(dueBadge("2026-11-03", "started", NOW)?.tone).toBe("");
  });

  it("stays the same day late in the evening", () => {
    const late = new Date(2026, 9, 30, 23, 30).getTime();
    expect(dueBadge("2026-10-30", "started", late)?.when).toBe("Due today");
    expect(dueBadge("2026-10-31", "started", late)?.when).toBe("Due tomorrow");
  });

  it("names the year only when it is not this year", () => {
    expect(dueBadge("2027-01-15", "started", NOW)?.date).toBe("Fri, Jan 15, 2027");
  });

  it("shows nothing without a date, on a closed task, or on a shape nobody expected", () => {
    expect(dueBadge(null, "started", NOW)).toBeNull();
    expect(dueBadge("", "started", NOW)).toBeNull();
    expect(dueBadge({ d: 1 }, "started", NOW)).toBeNull();
    expect(dueBadge("soon", "started", NOW)).toBeNull();
    expect(dueBadge("2026-10-20", "completed", NOW)).toBeNull();
    expect(dueBadge("2026-10-20", "canceled", NOW)).toBeNull();
  });

  it("takes a full timestamp by its date", () => {
    expect(dueBadge("2026-10-30T00:00:00.000Z", "unstarted", NOW)?.when).toBe("Due today");
  });
});
