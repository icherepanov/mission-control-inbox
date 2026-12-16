/* Text a person reads on a card keeps its shape and loses its markup: lists,
 * code blocks and addresses in angle brackets stay, Slack emoji codes and
 * markdown escapes do not show as typed. */
import { describe, expect, it } from "vitest";
import { readableText, slackEmoji } from "../src/index";

describe("readableText", () => {
  it("keeps a code block's words instead of dropping them", () => {
    expect(readableText("The build log says:\n```Export failed. report-service has no retry for this step```")).toBe(
      "The build log says:\nExport failed. report-service has no retry for this step",
    );
    expect(readableText("```ts\nconst a = 1\n```")).toBe("const a = 1");
  });

  it("keeps line breaks, turns list marks into bullets, allows one blank line", () => {
    expect(readableText("Setup steps:\n- one\n* two\n\n\n\nthree")).toBe("Setup steps:\n• one\n• two\n\nthree");
  });

  it("keeps addresses in angle brackets", () => {
    expect(readableText("Beatrice Jones <beatrice@acme.example>\ncc:\texpenses@acme.example")).toBe("Beatrice Jones <beatrice@acme.example>\ncc: expenses@acme.example");
  });

  it("drops Slack bold, italics, quotes and unresolved channel tags", () => {
    expect(readableText("*Setup steps*\n> quoted\n_note_ in <#C0EXAMPLE03>")).toBe("Setup steps\nquoted\nnote in #channel");
  });

  it("reads markdown escapes as text and leaves snake_case and arithmetic alone", () => {
    expect(readableText("load time \\~2s, \\_internal_id, plan_eligible, 2 * 3")).toBe(
      "load time ~2s, _internal_id, plan_eligible, 2 * 3",
    );
  });

  it("removes what was cut mid-emphasis and stripMd's old [img] stand-in", () => {
    expect(readableText("*Hi team, the agenda is\nbelow")).toBe("Hi team, the agenda is\nbelow");
    expect(readableText("`npm run build")).toBe("npm run build");
    expect(readableText("layout is good [img] now")).toBe("layout is good now");
  });

  it("cuts a Slack link whose bar arrived encoded at the bar", () => {
    expect(readableText("<https://linear.app/x/issue/APP-412%7CAPP-412>")).toBe("https://linear.app/x/issue/APP-412");
  });

  it("removes zero-width characters and keeps emoji sequences whole", () => {
    expect(readableText("a​b c 👩‍💻")).toBe("ab c 👩‍💻");
  });
});

describe("slackEmoji", () => {
  it("shows the emoji, numbers keycaps, drops custom codes and skin tones", () => {
    expect(slackEmoji(":one: first :pray: :+1::skin-tone-2: :acme_logo:")).toBe("1. first 🙏 👍 ");
  });

  it("never touches times, ports or words with colons", () => {
    expect(slackEmoji("10:30:45 at https://x.io:8080/a and Note:thing:")).toBe("10:30:45 at https://x.io:8080/a and Note:thing:");
  });
});
