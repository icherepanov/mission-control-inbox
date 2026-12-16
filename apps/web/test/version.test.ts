import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APP_VERSION } from "../lib/version";

describe("APP_VERSION", () => {
  it("is the newest entry in CHANGELOG.md", () => {
    const md = readFileSync(new URL("../../../CHANGELOG.md", import.meta.url), "utf8");
    expect(/^## (\d+\.\d+\.\d+)/m.exec(md)?.[1]).toBe(APP_VERSION);
  });
});
