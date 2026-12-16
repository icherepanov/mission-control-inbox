import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* AGENTS.md is the map agents work from. A path in it that no longer
 * exists sends the next agent searching for nothing, so a move or rename
 * that forgets the doc fails here. Globs (*) are skipped. */
const root = new URL("../../../", import.meta.url);
const doc = readFileSync(new URL("AGENTS.md", root), "utf8");

function expand(p: string): string[] {
  const m = /^(.*)\{([^}]+)\}(.*)$/.exec(p);
  if (m) return m[2].split(",").flatMap((o) => expand(m[1] + o + m[3]));
  if (p.includes("<source>")) return ["gmail", "slack", "linear"].map((s) => p.replace("<source>", s));
  return [p];
}

describe("AGENTS.md", () => {
  it("names only paths that exist", () => {
    const paths = [...doc.matchAll(/`((?:apps|packages|config|docs)\/[^`\s]+)`/g)].map((m) => m[1].replace(/[,.]$/, ""));
    const missing = paths
      .filter((p) => !p.includes("*"))
      .flatMap(expand)
      .filter((p) => !existsSync(new URL(p, root)));
    expect(paths.length).toBeGreaterThan(20);
    expect(missing).toEqual([]);
  });
});
