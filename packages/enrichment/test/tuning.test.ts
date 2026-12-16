import { describe, expect, it } from "vitest";
import type { InstanceConfig } from "@mission-control/config";
import { buildTuningSystemPrompt, interpretTuningAnswer } from "../src/tuning";
import type { LLMGateway } from "../src/gateway";

/* The tuning interview turns one spoken answer into the handful of fields a
 * person is allowed to set about their own feed. The model is untrusted: every
 * field is rebuilt from its reply, and the two things that would hurt someone
 * (a defer entry that parks security or billing, and a made-up list length)
 * are refused here rather than downstream. */

const cfg = {
  owner: {
    name: "Helen Ward",
    firstName: "Helen",
    role: "Analytics",
    company: "Acme",
    email: "helen@acme.example",
  },
  teamNames: "Dane, Felix, Dana, Rory",
} as unknown as InstanceConfig;

function gatewayReturning(text: string): LLMGateway & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    prompts,
    complete: async (args: { system: string; prompt: string }) => {
      prompts.push(args.prompt);
      return text;
    },
  } as LLMGateway & { prompts: string[] };
}

const ask = (reply: string, question = "Who must never wait on you?") =>
  interpretTuningAnswer({
    gateway: gatewayReturning(reply),
    cfg,
    transcript: "whatever they said",
    question,
    teamNames: "Dane, Felix",
  });

describe("interpretTuningAnswer", () => {
  it("keeps the words a person actually used", async () => {
    const p = await ask(
      JSON.stringify({
        people: ["Dane Foley", "theo@acme.example"],
        focus: ["Project Northstar", "webinars"],
        channels: ["#launch-room"],
        defer: ["recruiting"],
        role: "Analytics lead",
        startHour: 8,
        summary: "Got it: Dane first, Northstar before anything else.",
      }),
    );
    expect(p.people).toEqual(["Dane Foley", "theo@acme.example"]);
    expect(p.focus).toEqual(["Project Northstar", "webinars"]);
    // sourceMeta stores a channel bare, so the "#" someone says is dropped
    expect(p.channels).toEqual(["launch-room"]);
    expect(p.defer).toEqual(["recruiting"]);
    expect(p.role).toBe("Analytics lead");
    expect(p.startHour).toBe(8);
    expect(p.summary).toContain("Dane first");
  });

  it("refuses to park anything that costs money or breaks something", async () => {
    const p = await ask(
      JSON.stringify({
        defer: [
          "recruiting",
          "security alerts",
          "invoices from vendors",
          "the outage channel",
          "GDPR review",
        ],
      }),
    );
    expect(p.defer).toEqual(["recruiting"]);
  });

  it("drops entries too short to mean anything, and duplicates", async () => {
    const p = await ask(
      JSON.stringify({ focus: ["ab", "", "  ", "FAQ", "faq", " faq ", "help center"] }),
    );
    expect(p.focus).toEqual(["FAQ", "help center"]);
  });

  it("caps a list the model over-filled", async () => {
    const p = await ask(
      JSON.stringify({ people: Array.from({ length: 30 }, (_, i) => `person-${i}`) }),
    );
    expect(p.people.length).toBe(12);
  });

  it("takes an hour only when it is a real hour of the day", async () => {
    expect((await ask(JSON.stringify({ startHour: 0 }))).startHour).toBe(0);
    expect((await ask(JSON.stringify({ startHour: 23 }))).startHour).toBe(23);
    for (const bad of [24, -1, 9.5, "morning", null]) {
      expect((await ask(JSON.stringify({ startHour: bad }))).startHour).toBe(null);
    }
  });

  it("ignores lists that are not lists of strings", async () => {
    const p = await ask(JSON.stringify({ people: "Dane", focus: 42, channels: null }));
    expect(p.people).toEqual([]);
    expect(p.focus).toEqual([]);
    expect(p.channels).toEqual([]);
  });

  it("says so plainly when the model answers with prose", async () => {
    const p = await ask("Sure! I think you probably want Dane.");
    expect(p.people).toEqual([]);
    expect(p.summary).toContain("type it in");
  });

  it("sends the question along, so one word lands in the right list", async () => {
    const gw = gatewayReturning("{}");
    await interpretTuningAnswer({
      gateway: gw,
      cfg,
      transcript: "Dane",
      question: "Who must never wait on you?",
      teamNames: "Dane",
    });
    expect(gw.prompts[0]).toContain("Who must never wait on you?");
    expect(gw.prompts[0]).toContain("Dane");
  });
});

describe("buildTuningSystemPrompt", () => {
  it("names the colleagues so a half-heard name gets spelled right", () => {
    const s = buildTuningSystemPrompt(cfg, "Dane Foley, Felix");
    expect(s).toContain("Dane Foley, Felix");
    expect(s).toContain("acme.example");
  });

  it("forbids the categories that would hide mail", () => {
    const s = buildTuningSystemPrompt(cfg, "");
    expect(s.toLowerCase()).toContain("never anything about security");
    expect(s).toContain("Never invent a name");
  });
});
