import { describe, expect, it } from "vitest";
import { cleanSlack, imageUrls, stripMd } from "../src/text";

describe("imageUrls", () => {
  it("extracts every markdown image URL in order", () => {
    expect(
      imageUrls(
        "Before ![one](https://uploads.linear.app/a/one.png) middle ![two](https://uploads.linear.app/b/two.png) after",
      ),
    ).toEqual(["https://uploads.linear.app/a/one.png", "https://uploads.linear.app/b/two.png"]);
  });

  it("handles empty alt text and a title after the URL", () => {
    expect(imageUrls('![](https://uploads.linear.app/a/x.png "Screen Shot")')).toEqual([
      "https://uploads.linear.app/a/x.png",
    ]);
  });

  it("ignores plain links and dedupes repeats", () => {
    expect(
      imageUrls(
        "[doc](https://example.com/doc) ![s](https://u.app/s.png) again ![s](https://u.app/s.png)",
      ),
    ).toEqual(["https://u.app/s.png"]);
  });

  it("returns [] for image-free text, empty and non-string input", () => {
    expect(imageUrls("no pictures here")).toEqual([]);
    expect(imageUrls("")).toEqual([]);
    expect(imageUrls(undefined)).toEqual([]);
  });

  it("captures the URL that stripMd's [img] placeholder replaces", () => {
    const md = "look: ![shot](https://uploads.linear.app/a/shot.png)";
    expect(stripMd(md)).toBe("look: [img]");
    expect(imageUrls(md)).toEqual(["https://uploads.linear.app/a/shot.png"]);
  });
});

describe("cleanSlack: group and whole-room mentions", () => {
  it("renders them the way Slack shows them", () => {
    expect(cleanSlack("<!here> design review at 3")).toBe("@here design review at 3");
    expect(cleanSlack("<!channel|channel> please note")).toBe("@channel please note");
    expect(cleanSlack("<!everyone> heads up")).toBe("@everyone heads up");
    expect(cleanSlack("<!subteam^S0GRO|@gro> numbers by EOD")).toBe("@gro numbers by EOD");
    expect(cleanSlack("<!subteam^S0GRO> numbers")).toBe("@group numbers");
  });
});
