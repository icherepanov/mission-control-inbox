/* Linear markdown on the card reads like Linear: pictures inline, people and
 * tickets by name, code untouched, nothing unescaped. */
import { describe, expect, it } from "vitest";
import { factHtml, linearMd } from "../lib/textui";

const proxy = (u: string) => "/api/linear/file?u=" + encodeURIComponent(u);

describe("linearMd", () => {
  it("shows Linear uploads inline through the proxy, other images as links", () => {
    const h = linearMd("See ![shot](https://uploads.linear.app/a/b.png) and ![x](https://example.com/c.png)", proxy);
    expect(h).toContain('<img class="mdimg" src="/api/linear/file?u=https%3A%2F%2Fuploads.linear.app%2Fa%2Fb.png" alt="shot" loading="lazy">');
    // a click opens it full size, through the same proxy
    expect(h).toContain('<a data-ext="/api/linear/file?u=https%3A%2F%2Fuploads.linear.app%2Fa%2Fb.png" title="Open full size">');
    expect(h).toContain('<a data-link="https://example.com/c.png">x</a>');
  });
  it("names people and tickets", () => {
    const h = linearMd("ping https://linear.app/acme/profiles/alex about https://linear.app/acme/issue/GRO-12/new-pricing-page", proxy);
    expect(h).toContain('<b class="mention">@alex</b>');
    expect(h).toContain('<a data-link="https://linear.app/acme/issue/GRO-12/new-pricing-page">GRO-12</a>');
  });
  it("keeps code verbatim and escapes everything", () => {
    const h = linearMd("```\nconst a = **b**; <script>\n```\n<img src=x onerror=alert(1)>", proxy);
    expect(h).toContain("<pre><code>const a = **b**; &lt;script&gt;</code></pre>");
    expect(h).not.toContain("<script>");
    expect(h).not.toContain("<img src=x");
  });
  it("renders quotes, headings and bullets", () => {
    const h = linearMd("## Goal\n\n> they asked twice\n\n- one\n- two", proxy);
    expect(h).toContain("<h2>Goal</h2>");
    expect(h).toContain('<span class="mdquote">they asked twice</span>');
    expect(h).toMatch(/<\/p><ul><li>one<\/li>\s*<li>two<\/li><\/ul>$/);
  });
});

/* A brief's facts lead with a label ("Goal:", "Decided Oct 21, Jordan:"),
 * bold on the card so the goal, each decision and what is open read at a
 * glance. */
describe("factHtml", () => {
  it("bolds the label before the colon and escapes both halves", () => {
    expect(factHtml("Decided Oct 21, Jordan: primary metric is <trialStarted>")).toBe(
      '<b class="factlabel">Decided Oct 21, Jordan:</b> primary metric is &lt;trialStarted&gt;',
    );
    expect(factHtml("Goal: get more people to finish setup")).toBe('<b class="factlabel">Goal:</b> get more people to finish setup');
    expect(factHtml("Decided Oct 21: launch after the security review")).toContain('<b class="factlabel">Decided Oct 21:</b>');
  });

  it("leaves a fact without a label alone: a time, a link, a plain sentence", () => {
    expect(factHtml("Starts at 10:30 UTC")).toBe("Starts at 10:30 UTC");
    expect(factHtml("Cory is blocked on Rory")).toBe("Cory is blocked on Rory");
    expect(factHtml("https://linear.app/x")).toContain("data-link");
  });
});

/* Linear writes tables as pipe rows, escapes marks ("\~30s") and italics with
 * single stars; none of the three may show as typed on the card. */
describe("linearMd: tables, escapes, italics", () => {
  it("renders a pipe table with its header, without the dash row", () => {
    const h = linearMd("Results:\n\n| Plan | Share |\n| -- | -- |\n| Team | **12%** |\n\nafter", (u) => u);
    expect(h).toBe(
      '<p>Results:</p><div class="mdtable"><table><thead><tr><th>Plan</th><th>Share</th></tr></thead>' +
        "<tbody><tr><td>Team</td><td><b>12%</b></td></tr></tbody></table></div><p>after</p>",
    );
  });

  it("reads escapes as text, italics as italics, snake_case as words", () => {
    expect(linearMd("time \\~30s, \\_page_id, *note*, trial_started", (u) => u)).toBe(
      "<p>time ~30s, _page_id, <i>note</i>, trial_started</p>",
    );
  });

  it("does not put a code block inside a paragraph", () => {
    expect(linearMd("code:\n\n```\nx = 1\n```\n\nend", (u) => u)).toBe("<p>code:</p><pre><code>x = 1</code></pre><p>end</p>");
  });
});
