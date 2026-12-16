import { describe, expect, it } from "vitest";
import { markConversationRead, parseSlackItemId, sendSlackMessage } from "../src/send";
import type { SlackSendClientLike } from "../src/send";

describe("parseSlackItemId", () => {
  it("extracts channel + thread for threaded items", () => {
    expect(parseSlackItemId("slack:C0123|1712345.6789")).toEqual({
      channel: "C0123",
      threadTs: "1712345.6789",
    });
  });
  it("extracts channel only for DM-window items", () => {
    expect(parseSlackItemId("slack:D0456|chan:1712000")).toEqual({ channel: "D0456" });
  });
  it("returns null for non-slack ids", () => {
    expect(parseSlackItemId("gmail:abc")).toBeNull();
  });
});

describe("sendSlackMessage", () => {
  it("posts into the thread when threadTs is given", async () => {
    const calls: { channel: string; text: string; thread_ts?: string }[] = [];
    const client: SlackSendClientLike = {
      chat: {
        postMessage: async (args) => {
          calls.push(args);
          return { ok: true, ts: "1712345.9999", channel: args.channel };
        },
      },
    };
    const res = await sendSlackMessage(client, {
      channel: "C0123",
      text: "On it — will confirm by Thursday.",
      threadTs: "1712345.6789",
    });
    expect(res.ok).toBe(true);
    expect(res.ts).toBe("1712345.9999");
    expect(calls[0].thread_ts).toBe("1712345.6789");
  });

  it("surfaces the Slack error string", async () => {
    const client: SlackSendClientLike = {
      chat: { postMessage: async () => ({ ok: false, error: "not_in_channel" }) },
    };
    const res = await sendSlackMessage(client, { channel: "C1", text: "hi" });
    expect(res.ok).toBe(false);
    expect(res.error).toBe("not_in_channel");
  });

  it("rejects empty text without calling Slack", async () => {
    const client: SlackSendClientLike = {
      chat: {
        postMessage: async () => {
          throw new Error("should not be called");
        },
      },
    };
    const res = await sendSlackMessage(client, { channel: "C1", text: "  " });
    expect(res.ok).toBe(false);
  });
});

describe("markConversationRead", () => {
  it("marks the channel read up to the card's newest message", async () => {
    const calls: { channel: string; ts: string }[] = [];
    const client: SlackSendClientLike = {
      chat: { postMessage: async () => ({ ok: true }) },
      conversations: {
        mark: async (args) => {
          calls.push(args);
          return { ok: true };
        },
      },
    };
    const res = await markConversationRead(client, "D0456", 1784745960123);
    expect(res.ok).toBe(true);
    expect(calls).toEqual([{ channel: "D0456", ts: "1784745960.123000" }]);
  });

  it("fails soft on missing scope", async () => {
    const client: SlackSendClientLike = {
      chat: { postMessage: async () => ({ ok: true }) },
      conversations: { mark: async () => ({ ok: false, error: "missing_scope" }) },
    };
    const res = await markConversationRead(client, "D1", 1000);
    expect(res.ok).toBe(false);
    expect(res.error).toBe("missing_scope");
  });

  /* conversations.mark SETS the read cursor, in either direction. Reading a DM
   * in Slack moves Slack's cursor to the newest message; clearing an older card
   * afterwards must not drag it back and light up everything in between as
   * unread. The mark may only ever move forward. */
  function markClient(lastRead?: string) {
    const calls: { channel: string; ts: string }[] = [];
    const client: SlackSendClientLike = {
      chat: { postMessage: async () => ({ ok: true }) },
      conversations: {
        mark: async (args) => {
          calls.push(args);
          return { ok: true };
        },
        ...(lastRead === undefined
          ? {}
          : { info: async () => ({ ok: true, channel: { last_read: lastRead } }) }),
      },
    };
    return { client, calls };
  }

  it("does NOT rewind the cursor when Slack has already read further", async () => {
    // read up to 20:00 in Slack; the card's newest message is 19:00
    const { client, calls } = markClient("1784750400.000000"); // later
    const res = await markConversationRead(client, "D1", 1784746800000); // earlier
    expect(res.ok).toBe(true);
    expect(res.skipped).toBe(true);
    expect(calls).toEqual([]); // nothing was un-read
  });

  it("does nothing when the cursor is already exactly at the card", async () => {
    const { client, calls } = markClient("1784746800.000000");
    const res = await markConversationRead(client, "D1", 1784746800000);
    expect(res.skipped).toBe(true);
    expect(calls).toEqual([]);
  });

  it("still marks when the card is newer than the cursor", async () => {
    const { client, calls } = markClient("1784746800.000000"); // earlier
    const res = await markConversationRead(client, "D1", 1784750400000); // later
    expect(res.ok).toBe(true);
    expect(res.skipped).toBeUndefined();
    expect(calls).toEqual([{ channel: "D1", ts: "1784750400.000000" }]);
  });

  it("marks when Slack has never been read in that conversation", async () => {
    const { client, calls } = markClient("0000000000.000000");
    await markConversationRead(client, "D1", 1784750400000);
    expect(calls).toHaveLength(1);
  });

  it("marks anyway when the cursor cannot be read, rather than silently skipping", async () => {
    // no info method at all (an older client), and info that throws
    const noInfo = markClient();
    await markConversationRead(noInfo.client, "D1", 1784750400000);
    expect(noInfo.calls).toHaveLength(1);

    const calls: { channel: string; ts: string }[] = [];
    const throwing: SlackSendClientLike = {
      chat: { postMessage: async () => ({ ok: true }) },
      conversations: {
        mark: async (args) => {
          calls.push(args);
          return { ok: true };
        },
        info: async () => {
          throw new Error("ratelimited");
        },
      },
    };
    await markConversationRead(throwing, "D1", 1784750400000);
    expect(calls).toHaveLength(1);
  });

  it("treats an unparseable last_read as unknown and marks", async () => {
    const { client, calls } = markClient("");
    await markConversationRead(client, "D1", 1784750400000);
    expect(calls).toHaveLength(1);
  });
});
