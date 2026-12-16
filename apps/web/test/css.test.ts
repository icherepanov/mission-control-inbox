import { readFileSync } from "node:fs";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

/* Redeclaring a property for the same selector makes every earlier copy dead:
 * an edit to one of those copies changes nothing on screen. This keeps
 * globals.css at one declaration per selector, property and @media context, so
 * the declaration you find is the one in effect. */
const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

describe("globals.css", () => {
  it("declares each selector + property once per @media context", () => {
    const seen = new Map<string, number>();
    const dupes: string[] = [];
    postcss.parse(css).walkDecls((d) => {
      const rule = d.parent;
      if (!rule || rule.type !== "rule") return;
      const at: string[] = [];
      for (let p = rule.parent; p && p.type === "atrule"; p = p.parent) at.unshift(`@${(p as postcss.AtRule).name} ${(p as postcss.AtRule).params}`);
      if (at.some((a) => /keyframes/.test(a))) return;
      // a vendor-prefixed value in the same rule is a deliberate fallback
      if (/-(webkit|moz|ms)-/.test(d.value)) return;
      for (const sel of (rule as postcss.Rule).selectors) {
        const key = `${at.join(" ")} ${sel.replace(/\s+/g, " ").trim()} { ${d.prop} }`;
        const line = d.source?.start?.line ?? 0;
        if (seen.has(key)) dupes.push(`${key} at lines ${seen.get(key)} and ${line}`);
        else seen.set(key, line);
      }
    });
    expect(dupes).toEqual([]);
  });
});
