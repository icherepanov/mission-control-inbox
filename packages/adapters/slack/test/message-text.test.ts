import { describe, expect, it } from "vitest";
import { messageText } from "../src/message-text";

/* Direct tests for the pure parsing layer, including the edge cases a full
 * poll() does not reach (depth cap, emoji/user leaves, link fallback). */

describe("messageText — plain and forwarded", () => {
  it("returns the message's own text untouched", () => {
    expect(messageText({ text: "just words" })).toBe("just words");
  });

  it("renders a forward as a quote with author and channel", () => {
    expect(
      messageText({
        text: "",
        attachments: [
          { author_name: "Theo Park", channel_name: "eng", text: "ship it", is_msg_unfurl: true },
        ],
      }),
    ).toBe("↪ Theo Park in #eng: ship it");
  });

  it("keeps the forwarder's note ABOVE the quote", () => {
    const out = messageText({
      text: "worth a look",
      attachments: [{ author_name: "Theo", text: "the original" }],
    });
    expect(out.indexOf("worth a look")).toBeLessThan(out.indexOf("the original"));
  });

  it("uses an unfurl only when the message says nothing itself", () => {
    const unfurl = { title: "Loom", text: "4 minute walkthrough", service_name: "Loom" };
    expect(messageText({ text: "see this", attachments: [unfurl] })).toBe("see this");
    expect(messageText({ text: "", attachments: [unfurl] })).toContain("4 minute walkthrough");
  });
});

describe("blockText via messageText — Block Kit walking", () => {
  const rich = (elements: unknown[]) => ({
    text: "",
    blocks: [{ type: "rich_text", elements: [{ type: "rich_text_section", elements }] }],
  });

  it("joins rich_text_section pieces inline, preserving edge spaces", () => {
    expect(
      messageText(
        rich([
          { type: "text", text: "Deploy finished — " },
          { type: "link", url: "https://x.io/91", text: "build 91" },
          { type: "text", text: " is live" },
        ]),
      ),
    ).toBe("Deploy finished — build 91 is live");
  });

  it("falls back to the URL when a link has no text", () => {
    expect(messageText(rich([{ type: "link", url: "https://x.io/91" }]))).toBe("https://x.io/91");
  });

  it("renders emoji as :name: and keeps user mentions raw for the resolver", () => {
    expect(
      messageText(rich([{ type: "emoji", name: "fire" }, { type: "text", text: " " }, { type: "user", user_id: "U123" }])),
    ).toBe(":fire: <@U123>");
  });

  it("walks fields and nested blocks with newlines between blocks", () => {
    const out = messageText({
      text: "",
      blocks: [
        { type: "section", text: { type: "mrkdwn", text: "header" } },
        { type: "section", fields: [{ type: "mrkdwn", text: "left" }, { type: "mrkdwn", text: "right" }] },
      ],
    });
    expect(out).toBe("header\nleft\nright");
  });

  it("stops at the depth cap instead of recursing forever", () => {
    // build a 12-deep nest; the cap is 8
    let node: Record<string, unknown> = { type: "text", text: "deep" };
    for (let i = 0; i < 12; i++) node = { type: "rich_text_section", elements: [node] };
    expect(messageText({ text: "", blocks: [node] })).toBe("");
    // and a shallow one still resolves
    let ok: Record<string, unknown> = { type: "text", text: "shallow" };
    for (let i = 0; i < 3; i++) ok = { type: "rich_text_section", elements: [ok] };
    expect(messageText({ text: "", blocks: [ok] })).toBe("shallow");
  });

  it("survives junk shapes", () => {
    expect(messageText({ text: "", blocks: [null, 42, "str", { type: "unknown" }] })).toBe("");
    expect(messageText({ text: "", attachments: "not-an-array" as unknown as [] })).toBe("");
  });
});
