// The shared UI's pages (packages/ui/src/render.js): the side nav, and what each page draws.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = (name) =>
  readFileSync(new URL(`../../ui/src/${name}`, import.meta.url), "utf8");

const { renderHome, PAGES } = new Function(
  "EYE",
  `${source("risk.js")}\n${source("render.js")}\nreturn { renderHome, PAGES };`,
)({});

const model = {
  now: Date.parse("2026-12-08T09:00:00"),
  queue: {
    items: [
      { actionId: "a1", action: { op: "send_email", target: "someone" } },
    ],
  },
  settings: true,
};
const panels = (html) =>
  [...html.matchAll(/class="pn [^"]*" data-id="(\w+)"/g)].map((x) => x[1]);

test("every page is in the side nav and marks itself current", () => {
  for (const page of Object.keys(PAGES)) {
    const html = renderHome({ ...model, page });
    for (const id of Object.keys(PAGES))
      assert.ok(html.includes(`data-page="${id}"`), `${page}: no ${id} entry`);
    assert.equal(html.match(/aria-current="page"/g).length, 1);
    assert.match(
      html,
      new RegExp(`data-page="${page}" [^>]*aria-current="page"`),
    );
  }
});

test("a page draws its own panels, even ones hidden or sized on Home", () => {
  const layout = { p: { needs: { hidden: true }, handled: { h: 400 } } };
  const html = renderHome({ ...model, page: "approvals" }, layout, {});
  assert.deepEqual(panels(html), ["needs", "handled"]);
  assert.ok(!html.includes("--h:400px"));
  assert.ok(!html.includes('data-lo="edit"') && !html.includes("rz"));
});

test("an unknown or missing page is Home, with the approvals badge", () => {
  for (const page of [undefined, "files"]) {
    const html = renderHome({ ...model, page });
    assert.ok(html.includes("Good morning"));
    assert.ok(html.includes("One thing needs you."));
    assert.ok(html.includes('<i class="badge">1</i>'));
    assert.ok(html.includes('data-lo="edit"'));
  }
});

test("Settings is offered only where the face has a settings panel", () => {
  assert.ok(renderHome(model).includes('data-lo="settings"'));
  assert.ok(
    !renderHome({ ...model, settings: false }).includes('data-lo="settings"'),
  );
});
