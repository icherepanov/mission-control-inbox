/* Client-side text/markdown helpers. */

export function esc(x: unknown): string {
  return String(x ?? "").replace(
    /[&<>"']/g,
    (c) =>
      (({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }) as Record<string, string>)[c],
  );
}

export function age(ts: number): string {
  if (!ts) return "";
  const m = (Date.now() - ts) / 6e4;
  if (m < 1) return "just now";
  if (m < 60) return Math.floor(m) + "m ago";
  if (m < 1440) return Math.floor(m / 60) + "h ago";
  return Math.floor(m / 1440) + "d ago";
}

export function abs(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const days = (Date.now() - ts) / 864e5;
  return days > 6
    ? d.toLocaleDateString([], { month: "short", day: "numeric" }) +
        " " +
        d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { weekday: "short" }) +
        " " +
        d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function hhmm(ts: number): string {
  return new Date(ts).toLocaleString([], {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const URLRE = /https?:\/\/[^\s<>"')\]]+/g;

export function shortUrl(u: string): string {
  try {
    const x = new URL(u.replace(/&amp;/g, "&"));
    let p = decodeURIComponent(x.pathname);
    if (p.length > 28) p = p.slice(0, 28) + "…";
    return x.hostname.replace(/^www\./, "") + (p === "/" ? "" : p);
  } catch {
    return u.slice(0, 44);
  }
}

/** input must already be escaped */
export function linkify(escaped: string): string {
  return String(escaped).replace(
    URLRE,
    (u) => `<a data-link="${u}">${esc(shortUrl(u))}</a>`,
  );
}

/** One fact of a brief, with its label in bold: "Goal:", "Decided Oct 21,
 * Jordan:", "Open:", "You:". A task's facts tell its goal, each decision,
 * where it is and what is open; the labels make that readable at a glance.
 * A colon inside a time ("10:30") is not a label. */
export function factHtml(fact: string): string {
  const m = /^([A-Z][^:]{0,40}):\s+(\S[\s\S]*)$/.exec(fact);
  if (!m || /https?$/i.test(m[1]!)) return linkify(esc(fact));
  return `<b class="factlabel">${esc(m[1])}:</b> ${linkify(esc(m[2]))}`;
}

export function md2html(t: string): string {
  let x = esc(String(t ?? ""));
  x = x.replace(
    /\[([^\]]+)\]\((?:&lt;)?([^)\s]+?)(?:&gt;)?\)/g,
    (_m, txt, u) => `<a data-link="${u}">${txt}</a>`,
  );
  x = x
    .replace(/^######?\s*(.+)$/gm, "<h3>$1</h3>")
    .replace(/^###\s*(.+)$/gm, "<h3>$1</h3>")
    .replace(/^##\s*(.+)$/gm, "<h2>$1</h2>")
    .replace(/^#\s*(.+)$/gm, "<h1>$1</h1>");
  x = x
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    // *italic* and _italic_ (never inside a snake_case word), ~~gone~~
    .replace(/(?<![\w*])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![\w*])/g, "<i>$1</i>")
    .replace(/(?<![\w_])_(?=\S)([^_\n]+?)(?<=\S)_(?![\w_])/g, "<i>$1</i>")
    .replace(/~~([^~\n]+)~~/g, "<s>$1</s>");
  x = x
    // [ \t], not \s: \s crosses lines in /m mode, so a list ate the blank line
    // before it and glued itself onto the previous paragraph with <br>s
    .replace(/^[ \t]*[-*][ \t]+(.+)$/gm, "<li>$1</li>")
    .replace(/(<li>[\s\S]*?<\/li>)(?!\s*<li>)/g, "<ul>$1</ul>");
  x = x
    .split(/\n{2,}/)
    .map((p) =>
      /^<(h\d|ul|li)/.test(p.trim()) ? p : "<p>" + p.replace(/\n/g, "<br>") + "</p>",
    )
    .join("");
  x = x.replace(
    /(?<!["=])https?:\/\/[^\s<>"')\]]+/g,
    (u) => `<a data-link="${u}">${esc(shortUrl(u))}</a>`,
  );
  return x;
}

/** A pipe table as HTML: the first row is the header, the "| -- |" row is
 * dropped, each cell's inline markdown is rendered. Scrolls sideways when
 * wide (.mdtable). */
function mdTable(block: string, imgSrc: (u: string) => string): string {
  const rows = block
    .trim()
    .split("\n")
    .map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()))
    .filter((cells) => !cells.every((c) => /^:?-{2,}:?$/.test(c) || c === ""));
  if (!rows.length) return "";
  const cell = (c: string) => linearMd(c, imgSrc).replace(/^<p>([\s\S]*)<\/p>$/, "$1");
  const [head, ...body] = rows;
  return (
    `<div class="mdtable"><table><thead><tr>${head!.map((c) => `<th>${cell(c)}</th>`).join("")}</tr></thead>` +
    `<tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${cell(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
  );
}

/* Linear markdown, rendered the way Linear shows it. On top of md2html:
 * - images inline, through the authenticated proxy (`imgSrc`);
 * - a profile link reads "@name", an issue link reads "GRO-12";
 * - fenced code stays verbatim, "> " lines are quotes.
 * Everything is escaped first, as in md2html; the placeholders are
 * private-use characters no text or regex in md2html touches. */
export function linearMd(md: string, imgSrc: (u: string) => string): string {
  const keep: string[] = [];
  const hold = (html: string) => `\uE000${keep.push(html) - 1}\uE001`;
  let x = String(md ?? "");
  // fenced code first: nothing inside it is markdown
  x = x.replace(/```[^\n]*\n([\s\S]*?)```/g, (_m, code: string) => hold(`<pre><code>${esc(code.replace(/\n$/, ""))}</code></pre>`));
  // images: only Linear's own uploads load (through the proxy); others are links
  x = x.replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (_m, alt: string, u: string) =>
    u.startsWith("https://uploads.linear.app/")
      ? hold(`<a data-ext="${esc(imgSrc(u))}" title="Open full size"><img class="mdimg" src="${esc(imgSrc(u))}" alt="${esc(alt)}" loading="lazy"></a>`)
      : `[${alt || "image"}](${u})`,
  );
  // escaped marks are text ("\\~30s" reads "~30s"), never markup
  x = x.replace(/\\([\\`*_{}[\]()#+\-.!~>|])/g, (_m, c: string) => hold(esc(c)));
  // tables: Linear writes them as pipe rows, which read as "| -- | -- |"
  x = x.replace(/(^|\n)((?:[ \t]*\|.*\|[ \t]*(?:\n|$))+)/g, (_m, lead: string, block: string) =>
    lead + hold(mdTable(block, imgSrc)) + "\n",
  );
  // people and tickets by name, not by URL
  x = x.replace(/https:\/\/linear\.app\/[\w-]+\/profiles\/([\w.-]+)/g, (_m, h: string) => hold(`<b class="mention">@${esc(h)}</b>`));
  x = x.replace(/(?<!\]\()https:\/\/linear\.app\/[\w-]+\/issue\/([A-Z][A-Z0-9]*-\d+)[^\s)>\]]*/g, (u: string, key: string) => `[${key}](${u})`);
  let html = md2html(x);
  html = html.replace(/(^|<br>|<p>)&gt;\s?([^<]*)/g, (_m, lead: string, q: string) => `${lead}<span class="mdquote">${q}</span>`);
  // a held block (table, code) alone in its paragraph is not wrapped in <p>
  html = html.replace(/<p>(\uE000\d+\uE001)<\/p>/g, "$1");
  return html.replace(/\uE000(\d+)\uE001/g, (_m, i: string) => keep[Number(i)] ?? "");
}
