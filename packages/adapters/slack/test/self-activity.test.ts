/* detectSelfActivity — Slack Events API shapes (Slack self-activity:
 * owner posts in the conversation -> resolve; owner reacts +1/✅ -> resolve
 * as acknowledged). */

import { describe, expect, it } from "vitest";
import type { AdapterContext } from "@mission-control/core";
import { detectSlackSelfActivity, createSlackSourceWithClient } from "../src/source";
import type { SlackClientLike } from "../src/source";

const OWNER = "U02OWNER";

describe("detectSlackSelfActivity — message events", () => {
  it("resolves the thread item when the owner replies in a thread", () => {
    const res = detectSlackSelfActivity(
      {
        type: "message",
        channel: "C0GRO",
        thread_ts: "1784278800.000102",
        ts: "1784282400.000203",
        user: OWNER,
      },
      OWNER,
    );
    expect(res).toEqual({
      itemId: "slack:C0GRO|1784278800.000102",
      evidence: "owner replied",
      ts: 1784282400000,
    });
  });

  it("resolves the channel-level prefix for a non-threaded owner message (dm-window prefix semantics)", () => {
    const res = detectSlackSelfActivity(
      { type: "message", channel: "D03RORY", ts: "1784304450.000350", user: OWNER },
      OWNER,
    );
    // dm-window items have ids "slack:D03RORY|chan:<windowStartTs>"; this
    // resolves their shared prefix "slack:D03RORY|chan".
    expect(res).toEqual({
      itemId: "slack:D03RORY|chan",
      evidence: "owner replied",
      ts: 1784304450000,
    });
  });

  it("ignores messages from anyone but the owner", () => {
    const res = detectSlackSelfActivity(
      { type: "message", channel: "C0GRO", ts: "1784282400.000203", user: "U04DANE" },
      OWNER,
    );
    expect(res).toBeNull();
  });

  it("unwraps an Events API event_callback envelope", () => {
    const res = detectSlackSelfActivity(
      {
        type: "event_callback",
        team_id: "T02ACME",
        event: {
          type: "message",
          channel: "C0GROWTH",
          ts: "1784278900.000500",
          user: OWNER,
        },
      },
      OWNER,
    );
    expect(res?.itemId).toBe("slack:C0GROWTH|chan");
  });
});

describe("detectSlackSelfActivity — reaction events", () => {
  const reaction = (over: Record<string, unknown>) => ({
    type: "reaction_added",
    user: OWNER,
    reaction: "+1",
    item: { type: "message", channel: "C0GROWTH", ts: "1784278800.000123" },
    event_ts: "1784279000.000001",
    ...over,
  });

  it.each(["+1", "thumbsup", "white_check_mark"])(
    "resolves as acknowledged when the owner reacts :%s:",
    (name) => {
      const res = detectSlackSelfActivity(reaction({ reaction: name }), OWNER);
      expect(res).toEqual({
        itemId: "slack:C0GROWTH|1784278800.000123",
        evidence: `owner acknowledged with :${name}:`,
        ts: 1784279000000,
      });
    },
  );

  it("ignores non-acknowledgment reactions", () => {
    expect(detectSlackSelfActivity(reaction({ reaction: "eyes" }), OWNER)).toBeNull();
  });

  it("ignores reactions from anyone but the owner", () => {
    expect(detectSlackSelfActivity(reaction({ user: "U03HELEN" }), OWNER)).toBeNull();
  });

  it("falls back to the item ts when event_ts is missing", () => {
    const res = detectSlackSelfActivity(reaction({ event_ts: undefined }), OWNER);
    expect(res?.ts).toBe(1784278800000);
  });
});

describe("detectSlackSelfActivity — unknown shapes", () => {
  it.each([null, undefined, 42, "message", {}, { type: "channel_created" }])(
    "returns null for %j",
    (event) => {
      expect(detectSlackSelfActivity(event, OWNER)).toBeNull();
    },
  );
});

describe("adapter.detectSelfActivity wiring", () => {
  it("uses the owner slack id from ctx.config", () => {
    const neverCalled = () => {
      throw new Error("network call in a self-activity test");
    };
    const client: SlackClientLike = {
      search: { messages: neverCalled },
      conversations: { list: neverCalled, history: neverCalled },
      users: { info: neverCalled },
    };
    const ctx: AdapterContext = {
      userId: "user-1",
      config: {
        owner: {
          email: "alex@acme.example",
          name: "Alex Montgomery",
          firstName: "Alex",
          slackUserId: OWNER,
        },
        linear: { triageTeam: "GRO", triageStatus: "Triage", lookbackDays: 7 },
        slack: { lookbackDays: 3 },
        freshHours: 24,
      },
      credentials: { userToken: "xoxp-fake" },
    };
    const adapter = createSlackSourceWithClient(client, ctx);
    expect(
      adapter.detectSelfActivity({
        type: "message",
        channel: "D03RORY",
        ts: "1784304450.000350",
        user: OWNER,
      }),
    ).toMatchObject({ itemId: "slack:D03RORY|chan" });
    expect(
      adapter.detectSelfActivity({
        type: "message",
        channel: "D03RORY",
        ts: "1784304450.000350",
        user: "U05RORY",
      }),
    ).toBeNull();
  });
});
