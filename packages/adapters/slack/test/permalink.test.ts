import { describe, expect, it } from "vitest";
import { slackHost, slackPermalink } from "../src/permalink";

describe("slackHost", () => {
  it("takes the workspace origin out of a search permalink", () => {
    expect(slackHost("https://acme.slack.com/archives/C0GEN/p1784415600000100")).toBe(
      "https://acme.slack.com",
    );
  });

  it("accepts the trailing-slash url auth.test reports", () => {
    expect(slackHost("https://acme.slack.com/")).toBe("https://acme.slack.com");
  });

  it("accepts an Enterprise Grid host", () => {
    expect(slackHost("https://acme.enterprise.slack.com/archives/C1/p1")).toBe(
      "https://acme.enterprise.slack.com",
    );
  });

  it("rejects hosts that cannot anchor a message", () => {
    // app.slack.com is the generic client: /archives/ on it opens Slack but
    // never the message
    expect(slackHost("https://app.slack.com")).toBeUndefined();
    expect(slackHost("https://files.slack.com/files-pri/T1-F1/shot.png")).toBeUndefined();
    expect(slackHost("https://slack.com/pricing")).toBeUndefined();
  });

  it("rejects non-Slack and malformed input", () => {
    expect(slackHost("https://evil.example.com/archives/C1/p1")).toBeUndefined();
    // a lookalike suffix must not pass ("notslack.com" ends with "slack.com")
    expect(slackHost("https://notslack.com/archives/C1/p1")).toBeUndefined();
    expect(slackHost("http://acme.slack.com")).toBeUndefined();
    expect(slackHost("not a url")).toBeUndefined();
    expect(slackHost(undefined)).toBeUndefined();
  });
});

describe("slackPermalink", () => {
  const HOST = "https://acme.slack.com";

  it("builds the archive link for a channel message", () => {
    expect(slackPermalink(HOST, { channelId: "C0GEN", ts: "1784415600.000100" })).toBe(
      "https://acme.slack.com/archives/C0GEN/p1784415600000100",
    );
  });

  it("builds a DM link", () => {
    expect(slackPermalink(HOST, { channelId: "D08ABC", ts: "1784415600.000100" })).toBe(
      "https://acme.slack.com/archives/D08ABC/p1784415600000100",
    );
  });

  it("carries thread_ts for a reply, so it opens inside the thread", () => {
    expect(
      slackPermalink(HOST, {
        channelId: "C0GEN",
        ts: "1784415900.000200",
        threadTs: "1784415600.000100",
      }),
    ).toBe(
      "https://acme.slack.com/archives/C0GEN/p1784415900000200?thread_ts=1784415600.000100&cid=C0GEN",
    );
  });

  it("treats a thread ROOT as a plain channel message", () => {
    const ts = "1784415600.000100";
    expect(slackPermalink(HOST, { channelId: "C0GEN", ts, threadTs: ts })).toBe(
      "https://acme.slack.com/archives/C0GEN/p1784415600000100",
    );
  });

  it("pads a short fraction to Slack's 6 digits", () => {
    // "p1784415600001" points at no message at all
    expect(slackPermalink(HOST, { channelId: "C1", ts: "1784415600.0001" })).toBe(
      "https://acme.slack.com/archives/C1/p1784415600000100",
    );
    expect(slackPermalink(HOST, { channelId: "C1", ts: "1784415600" })).toBe(
      "https://acme.slack.com/archives/C1/p1784415600000000",
    );
  });

  it("returns nothing without a channel or a ts", () => {
    expect(slackPermalink(HOST, { channelId: "", ts: "1784415600.000100" })).toBeUndefined();
    expect(slackPermalink(HOST, { channelId: "C1", ts: "" })).toBeUndefined();
  });
});
