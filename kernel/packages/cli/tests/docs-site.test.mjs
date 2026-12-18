import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildDocsSite,
  renderMarkdown,
  rewriteLink,
  slug,
} from "../../../scripts/docs-site.mjs";

// T-341 phase 11: the documentation pages of the public site.

const docsDir = fileURLToPath(new URL("../../../docs", import.meta.url));

test("headings, lists, tables, code and quotes render", () => {
  const { title, html, headings } = renderMarkdown(
    [
      "# The `title`",
      "",
      "Text with **bold**, *italic*, `a<b` and [a doc](other.md#part).",
      "",
      "## Steps",
      "- one",
      "  - nested",
      "- two",
      "",
      "1. first",
      "2. second",
      "",
      "| a | b |",
      "|---|---|",
      "| 1 | x \\| y |",
      "",
      "```bash",
      "echo <hi> && ls",
      "```",
      "",
      "> quoted",
    ].join("\n"),
    "page.md",
  );
  assert.equal(title, "The title");
  assert.deepEqual(headings, [{ level: 2, text: "Steps", id: "steps" }]);
  assert.match(html, /<strong>bold<\/strong>, <em>italic<\/em>/);
  assert.match(html, /<code>a&lt;b<\/code>/);
  assert.match(html, /<a href="other\.html#part">a doc<\/a>/);
  assert.match(
    html,
    /<ul><li>one<ul><li>nested<\/li><\/ul><\/li><li>two<\/li><\/ul>/,
  );
  assert.match(html, /<ol><li>first<\/li><li>second<\/li><\/ol>/);
  assert.match(html, /<td>x \| y<\/td>/);
  assert.match(
    html,
    /<pre><code class="language-bash">echo &lt;hi&gt; &amp;&amp; ls<\/code><\/pre>/,
  );
  assert.match(html, /<blockquote><p>quoted<\/p><\/blockquote>/);
});

test("code and raw HTML in the source cannot become markup", () => {
  const { html } = renderMarkdown(
    "<script>alert(1)</script>\n\n`<b>` and *x*",
    "x.md",
  );
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /<code>&lt;b&gt;<\/code>/);
});

test("links go to a page, GitHub, or stay as they are", () => {
  assert.equal(rewriteLink("security.md"), "security.html");
  assert.equal(rewriteLink("security.md#keys"), "security.html#keys");
  assert.equal(rewriteLink("https://example.com/a"), "https://example.com/a");
  assert.equal(rewriteLink("#top"), "#top");
  assert.equal(
    rewriteLink("../packages/cli/src/x.ts"),
    "https://github.com/amoree-code/ocean/blob/main/kernel/packages/cli/src/x.ts",
  );
  assert.equal(slug("What `ocean` does?"), "what-ocean-does");
});

test("every doc becomes a page, with an index and a sitemap", async () => {
  const outDir = path.join(
    await mkdtemp(path.join(os.tmpdir(), "docs-site-")),
    "docs",
  );
  const made = buildDocsSite({ docsDir, outDir });
  const sources = (await readdir(docsDir)).filter((n) => n.endsWith(".md"));
  assert.equal(made.length, sources.length);
  const files = await readdir(outDir);
  for (const name of [...made, "index.html", "sitemap.xml"])
    assert.ok(files.includes(name), name);
  const index = await readFile(path.join(outDir, "index.html"), "utf8");
  for (const name of made) assert.ok(index.includes(`href="${name}"`), name);
  const sitemap = await readFile(path.join(outDir, "sitemap.xml"), "utf8");
  assert.match(sitemap, /ocean\/docs\/security\.html/);
  // No page keeps a Markdown marker of its own.
  for (const name of made) {
    const page = await readFile(path.join(outDir, name), "utf8");
    assert.doesNotMatch(
      page.replace(/<pre>[\s\S]*?<\/pre>|<code>[\s\S]*?<\/code>/g, ""),
      /\*\*|^#{1,6} /m,
      name,
    );
  }
});

test("the builder never empties the folder that holds the sources", async () => {
  // A throwaway tree: if the guard failed, only this would be lost.
  const root = await mkdtemp(path.join(os.tmpdir(), "docs-site-guard-"));
  const src = path.join(root, "docs");
  await mkdir(src);
  await writeFile(path.join(src, "a.md"), "# A\n");
  assert.throws(() => buildDocsSite({ docsDir: src, outDir: src }), /refusing/);
  assert.throws(
    () => buildDocsSite({ docsDir: src, outDir: root }),
    /refusing/,
  );
  assert.equal(await readFile(path.join(src, "a.md"), "utf8"), "# A\n");
  buildDocsSite({ docsDir: src, outDir: path.join(root, "site", "docs") });
});
