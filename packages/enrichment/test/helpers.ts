import { CanonicalItemSchema, type CanonicalItem } from "@mission-control/core";
import type { AiTask, InstanceConfig } from "@mission-control/config";
import type { LLMGateway } from "../src/index";
import itemsFixture from "../fixtures/items.batch.json";

/** Config used by all tests (the demo company's shape). */
export const testCfg: InstanceConfig = {
  owner: {
    email: "alex@acme.example",
    name: "Alex Montgomery",
    firstName: "Alex",
    role: "Head of Growth",
    company: "Acme",
    slackUserId: "U0EXAMPLE01",
    linearUserEmail: "alex@acme.example",
  },
  teamNames: "Dane=CEO, Felix, Jordan, Rory, Dana",
  vips: ["dane@acme.example"],
  team: ["felix", "jordan", "rory", "dana"],
  bizdevKeywords: ["vela", "tern"],
  autoSenders: ["no-reply"],
  autoSubjects: ["your receipt"],
  securityKeywords: ["cve-"],
  routing: { labels: [], projects: [] },
  linear: { triageTeam: "GRO", triageStatus: "Triage", keepInTriageLabels: [], lookbackDays: 7 },
  slack: { lookbackDays: 3 },
  language: "English",
  freshHours: 24,
  snoozeHour: 9,
};

/** Fixture batch parsed through the canonical zod schema (contract check). */
export function loadBatchItems(): CanonicalItem[] {
  return (itemsFixture as unknown[]).map((raw) => CanonicalItemSchema.parse(raw));
}

export interface CapturedCall {
  system: string;
  prompt: string;
  task: AiTask;
}

/** Fake gateway: records every call, returns the canned reply. Never hits the network. */
export function fakeGateway(reply: string): { gateway: LLMGateway; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const gateway: LLMGateway = {
    async complete(opts) {
      calls.push(opts);
      return reply;
    },
  };
  return { gateway, calls };
}

/** Extract the assistant text from an Anthropic Messages API response fixture. */
export function fixtureText(fixture: { content: { type: string; text: string }[] }): string {
  return fixture.content[0].text;
}
