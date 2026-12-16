import { describe, expect, it } from "vitest";
import { safeEqual } from "../lib/safe-equal";

describe("safeEqual", () => {
  it("accepts only the same string, whatever the length", () => {
    expect(safeEqual("open sesame", "open sesame")).toBe(true);
    expect(safeEqual("open", "open sesame")).toBe(false);
    expect(safeEqual("", "open sesame")).toBe(false);
    expect(safeEqual("open\0", "open")).toBe(false);
  });
});
