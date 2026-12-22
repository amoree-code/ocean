// Builds the documentation pages of the public site from docs/*.md (T-341 phase 11).
//
//   node scripts/docs-site.mjs [--out <folder>]     default: site/docs
//
// No dependency: a small Markdown reader that covers what docs/ uses (headings, paragraphs,
// lists, tables, fenced code, quotes, links, inline code, bold and italics). The pages are made
// by the Pages workflow and are not committed. A link to another doc becomes a link to its page;
// a link to any other file in the repository points at GitHub.
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SITE = "https://amoree-code.github.io/ocean";
const REPO = "https://github.com/amoree-code/ocean/blob/main/kernel";

const escapeHtml = (text) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

export const slug = (text) =>
  text
    .toLowerCase()
    .replace(/`/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");

// Where a link written in docs/<from> should point on the site.
export function rewriteLink(href, from = "x.md") {
  if (/^(https?:|mailto:|#)/.test(href)) return href;
  const [target, hash] = href.split("#");
  const resolved = posix.normalize(posix.join(posix.dirname(from), target));
  const suffix = hash ? `#${hash}` : "";
  if (/^[^/]+\.md$/.test(resolved))
    return `${resolved.replace(/\.md$/, ".html")}${suffix}`;
  if (resolved.startsWith("..") || resolved.startsWith("/"))
    return `${REPO}/${resolved.replace(/^(\.\.\/)+/, "")}${suffix}`;
  return `${REPO}/docs/${resolved}${suffix}`;
}

function inline(text, from) {
  const codes = [];
  let out = text.replace(/`([^`]+)`/g, (_, code) => {
    codes.push(`<code>${escapeHtml(code)}</code>`);
    return `\uE000${codes.length - 1}\uE000`;
  });
  out = escapeHtml(out);
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
    const target = rewriteLink(href.replace(/&amp;/g, "&"), from);
    return `<a href="${escapeHtml(target)}">${label}</a>`;
  });
  out = out
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:]|$)/g, "$1<em>$2</em>");
  return out.replace(/\uE000(\d+)\uE000/g, (_, i) => codes[Number(i)]);
}

const isTableRule = (line) =>
  /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
const cells = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, "|"));

// Markdown to { title, html, headings }. `from` is the doc's file name, for its links.
export function renderMarkdown(source, from = "x.md") {
  const lines = source
    .replace(/\r\n/g, "\n")
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n");
  const html = [];
  const headings = [];
  let title = "";
  let i = 0;
  const startsBlock = (line) =>
    /^(#{1,6}\s|```|>\s?|\s*([-*+]|\d+\.)\s|---+\s*$)/.test(line) ||
    (line.includes("|") && isTableRule(lines[i + 1] ?? ""));

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const fence = /^```\s*([\w-]*)/.exec(line);
    if (fence) {
      const body = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i]))
        body.push(lines[i++]);
      i += 1;
      const lang = fence[1] ? ` class="language-${escapeHtml(fence[1])}"` : "";
      html.push(
        `<pre><code${lang}>${escapeHtml(body.join("\n"))}</code></pre>`,
      );
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const text = heading[2];
      if (level === 1 && !title) title = text.replace(/`/g, "");
      const id = slug(text);
      if (level >= 2 && level <= 3)
        headings.push({ level, text: text.replace(/`/g, ""), id });
      html.push(`<h${level} id="${id}">${inline(text, from)}</h${level}>`);
      i += 1;
      continue;
    }
    if (/^---+\s*$/.test(line)) {
      html.push("<hr>");
      i += 1;
      continue;
    }
    if (line.includes("|") && isTableRule(lines[i + 1] ?? "")) {
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim())
        rows.push(cells(lines[i++]));
      html.push(
        `<div class="table"><table><thead><tr>${head.map((c) => `<th>${inline(c, from)}</th>`).join("")}</tr></thead><tbody>${rows
          .map(
            (row) =>
              `<tr>${row.map((c) => `<td>${inline(c, from)}</td>`).join("")}</tr>`,
          )
          .join("")}</tbody></table></div>`,
      );
      continue;
    }
    if (/^>\s?/.test(line)) {
      const body = [];
      while (i < lines.length && /^>\s?/.test(lines[i]))
        body.push(lines[i++].replace(/^>\s?/, ""));
      html.push(
        `<blockquote>${renderMarkdown(body.join("\n"), from).html}</blockquote>`,
      );
      continue;
    }
    if (/^\s*([-*+]|\d+\.)\s/.test(line)) {
      html.push(list());
      continue;
    }
    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !(para.length && startsBlock(lines[i]))
    )
      para.push(lines[i++].trim());
    html.push(`<p>${inline(para.join(" "), from)}</p>`);
  }

  // A list, with nesting by indentation; an item's continuation lines join it.
  function list() {
    const indentOf = (l) => /^\s*/.exec(l)[0].length;
    const base = indentOf(lines[i]);
    const ordered = /^\s*\d+\./.test(lines[i]);
    const tag = ordered ? "ol" : "ul";
    const items = [];
    while (i < lines.length) {
      const l = lines[i];
      const m = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(l);
      if (!m || indentOf(l) !== base || /^\d+\./.test(m[2]) !== ordered) break;
      let text = m[3];
      i += 1;
      let nested = "";
      while (i < lines.length && lines[i].trim()) {
        if (/^\s*([-*+]|\d+\.)\s/.test(lines[i])) {
          if (indentOf(lines[i]) > base) nested += list();
          else break;
        } else if (indentOf(lines[i]) > base) text += ` ${lines[i++].trim()}`;
        else break;
      }
      items.push(`<li>${inline(text, from)}${nested}</li>`);
      // A blank line between items of the same kind does not end the list.
      const next = /^(\s*)([-*+]|\d+\.)\s/.exec(lines[i + 1] ?? "");
      if (
        i < lines.length &&
        !lines[i].trim() &&
        next &&
        next[1].length === base &&
        /^\d+\./.test(next[2]) === ordered
      )
        i += 1;
    }
    return `<${tag}>${items.join("")}</${tag}>`;
  }

  return { title, html: html.join("\n"), headings };
}

const STYLE = `:root{--bg:#f7f9fb;--fg:#0f1b2a;--muted:#4a5a6e;--accent:#0b6bcb;--card:#fff;--border:#dde4ec;--code:#eef2f7}
@media(prefers-color-scheme:dark){:root{--bg:#0b1320;--fg:#e6edf5;--muted:#9fb0c4;--accent:#5aa9f5;--card:#111c2d;--border:#1f2e44;--code:#16243a}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.65 system-ui,-apple-system,Segoe UI,sans-serif}
a{color:var(--accent)}header{border-bottom:1px solid var(--border);background:var(--card)}
.bar,main{max-width:56rem;margin:0 auto;padding:1rem 1.25rem}.bar{display:flex;gap:1.25rem;align-items:baseline;flex-wrap:wrap}
.bar b{font-size:1.1rem}nav.docs{display:flex;flex-wrap:wrap;gap:.35rem 1rem;font-size:.92rem}
h1,h2,h3{line-height:1.25}h2{margin-top:2rem;border-bottom:1px solid var(--border);padding-bottom:.3rem}
code{background:var(--code);padding:.1em .35em;border-radius:4px;font:.9em ui-monospace,SFMono-Regular,Menlo,monospace}
pre{background:var(--code);padding:1rem;border-radius:8px;overflow:auto}pre code{background:none;padding:0}
.table{overflow:auto}table{border-collapse:collapse;width:100%;font-size:.95rem}th,td{border:1px solid var(--border);padding:.4rem .6rem;text-align:left;vertical-align:top}
blockquote{margin:1rem 0;padding:.1rem 1rem;border-inline-start:3px solid var(--accent);color:var(--muted)}
footer{color:var(--muted);font-size:.85rem;padding-bottom:3rem}`;

function page({ title, body, nav, file }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Ocean docs</title>
<meta name="description" content="${escapeHtml(title)}: Ocean documentation.">
<link rel="canonical" href="${SITE}/docs/${file}">
<style>${STYLE}</style>
</head>
<body>
<header><div class="bar"><b><a href="../">Ocean</a></b><nav class="docs">${nav}</nav></div></header>
<main>
${body}
<footer><hr>Source: <a href="${REPO}/docs/${file.replace(/\.html$/, ".md")}">docs/${file.replace(/\.html$/, ".md")}</a> on GitHub.</footer>
</main>
</body>
</html>
`;
}

// Writes the pages; returns what it made.
export function buildDocsSite({ docsDir, outDir }) {
  const names = readdirSync(docsDir)
    .filter((name) => name.endsWith(".md"))
    .sort();
  const docs = names.map((name) => {
    const { title, html } = renderMarkdown(
      readFileSync(join(docsDir, name), "utf8"),
      name,
    );
    return {
      name,
      file: name.replace(/\.md$/, ".html"),
      title: title || name.replace(/\.md$/, ""),
      html,
    };
  });
  // The output folder is emptied first: never one that holds the sources.
  const rel = relative(resolve(outDir), resolve(docsDir));
  // On another drive `relative` returns an absolute path: the folders cannot overlap.
  if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)))
    throw new Error(`refusing to empty ${outDir}`);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const nav = docs
    .map((d) => `<a href="${d.file}">${escapeHtml(d.title)}</a>`)
    .join("");
  for (const d of docs)
    writeFileSync(
      join(outDir, d.file),
      page({ title: d.title, body: d.html, nav, file: d.file }),
    );
  const listing = `<h1>Documentation</h1>\n<ul>${docs.map((d) => `<li><a href="${d.file}">${escapeHtml(d.title)}</a></li>`).join("")}</ul>`;
  writeFileSync(
    join(outDir, "index.html"),
    page({ title: "Documentation", body: listing, nav, file: "index.html" }),
  );
  const sitemap = [
    `${SITE}/`,
    `${SITE}/docs/`,
    ...docs.map((d) => `${SITE}/docs/${d.file}`),
  ];
  writeFileSync(
    join(outDir, "sitemap.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemap
      .map((url) => `  <url><loc>${url}</loc></url>`)
      .join("\n")}\n</urlset>\n`,
  );
  return docs.map((d) => d.file);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const at = process.argv.indexOf("--out");
  const outDir = resolve(
    at >= 0 ? (process.argv[at + 1] ?? "") : join(root, "site", "docs"),
  );
  if (at >= 0 && !process.argv[at + 1]) {
    console.error("--out needs a folder");
    process.exit(2);
  }
  const made = buildDocsSite({ docsDir: join(root, "docs"), outDir });
  console.log(`docs site: ${made.length} pages in ${outDir}`);
}
