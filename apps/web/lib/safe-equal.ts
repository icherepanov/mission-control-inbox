import { timingSafeEqual } from "node:crypto";

/** Compare two secrets in constant time, so the answer's timing says nothing
 * about how much of a guess was right. timingSafeEqual throws on a length
 * mismatch, which itself leaks the length: compare padded copies and fold the
 * length into the result. */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  const len = Math.max(ab.length, bb.length);
  const pa = Buffer.alloc(len);
  const pb = Buffer.alloc(len);
  ab.copy(pa);
  bb.copy(pb);
  return timingSafeEqual(pa, pb) && ab.length === bb.length;
}
