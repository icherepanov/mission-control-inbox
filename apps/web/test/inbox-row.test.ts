/* A list row says what the card is about, once: the sender in bold, then
 * the brief's line without the sender's name repeated. */
import { describe, expect, it } from "vitest";
import { dropLeadingName, rowLine } from "../components/Inbox";
import type { FeedCard } from "../lib/types";

describe("dropLeadingName", () => {
  it("drops the sender's first or full name when the line opens with it", () => {
    expect(dropLeadingName("Cory sent Dane the webinar slides", "Cory Blackwell")).toBe("sent Dane the webinar slides");
    expect(dropLeadingName("Cory Blackwell sent the invoice", "Cory Blackwell")).toBe("sent the invoice");
    expect(dropLeadingName("cory asks for the budget", "Cory")).toBe("asks for the budget");
  });
  it("leaves other lines alone", () => {
    expect(dropLeadingName("Route GRO-12 to Evangeline", "Dane Foley")).toBe("Route GRO-12 to Evangeline");
    expect(dropLeadingName("Corynn joined the call", "Cory")).toBe("Corynn joined the call");
    expect(dropLeadingName("Cory", "Cory")).toBe("Cory");
    expect(dropLeadingName("Anything", "")).toBe("Anything");
  });
});

describe("rowLine", () => {
  const card = (over: Partial<FeedCard>) => ({ title: "t", fromName: "Dane Foley", ...over }) as FeedCard;
  it("prefers the brief's line over the plan, which the chip already shows", () => {
    expect(
      rowLine(card({ digest: { line: "Dane wants the Q4 numbers" } as FeedCard["digest"], proposal: { title: "Route GRO-1 to Max" } as FeedCard["proposal"] })),
    ).toBe("wants the Q4 numbers");
  });
  it("falls back to the plan, then the title", () => {
    expect(rowLine(card({ proposal: { title: "Route GRO-1 to Max" } as FeedCard["proposal"] }))).toBe("Route GRO-1 to Max");
    expect(rowLine(card({ title: "GRO-1 · Fix the pricing page" }))).toBe("GRO-1 · Fix the pricing page");
  });
});
