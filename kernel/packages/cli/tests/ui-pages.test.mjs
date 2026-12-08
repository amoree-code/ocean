// The shared UI's pages (packages/ui/src/render.js): the side nav, and what each page draws.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = (name) =>
  readFileSync(new URL(`../../ui/src/${name}`, import.meta.url), "utf8");

const { renderHome, PAGES } = new Function(
  "ORB",
  `${source("risk.js")}\n${source("charts.js")}\n${source("vault.js")}\n${source("meetings.js")}\n${source("render.js")}\nreturn { renderHome, PAGES };`,
)('<svg class="ocean-orb" data-state="idle"></svg>');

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
    const html = renderHome({ ...model, files: true, meetings: true, page });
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

const busyModel = {
  ...model,
  profiles: [
    { name: "developer", description: "Writes code", skills: ["code-review"] },
    { name: "researcher", description: "Finds sources" },
    { name: '<x"y>', description: "<b>mine</b>" },
  ],
  runs: {
    runs: [
      {
        profile: "researcher",
        state: "completed",
        startedAt: "2026-12-07T10:00:00",
      },
      {
        profile: "researcher",
        state: "completed",
        startedAt: "2026-11-01T10:00:00",
      },
    ],
  },
  tasks: [{ state: "done", updatedMs: model.now, title: "t", id: "T-1" }],
};

test("Profiles shows the busiest one first picked, with only this week's runs", () => {
  const html = renderHome({ ...busyModel, page: "profiles" });
  assert.deepEqual(panels(html), ["profiles", "profile"]);
  assert.match(html, /data-prof="researcher"[^>]*aria-pressed="true"/);
  assert.ok(html.includes("Runs per day: 0, 0, 0, 0, 0, 1, 0"));
  assert.ok(!html.includes("<b>mine</b>") && !html.includes('<x"y>'));
});

test("a clicked profile shows its own detail, and says when it has no runs", () => {
  const html = renderHome({
    ...busyModel,
    page: "profiles",
    profile: "developer",
  });
  assert.match(html, /data-prof="developer"[^>]*aria-pressed="true"/);
  assert.ok(/No run in the last 7 days/i.test(html));
  assert.ok(html.includes("<span>code-review</span>"));
});

test("Home draws the four charts from the model, and no invented numbers", () => {
  const full = renderHome(busyModel);
  for (const id of ["done", "mix", "spend", "busiest"])
    assert.ok(panels(full).includes(id), id);
  assert.ok(full.includes("Tasks done per day, 1 in 14 days"));
  assert.ok(full.includes('data-prof="researcher"'));
  const none = renderHome(model);
  assert.ok(!none.includes('class="area"') && !none.includes('class="donut"'));
  assert.ok(/Cost report unavailable/i.test(none));
});

test("Files is offered only where the face has a vault", () => {
  assert.ok(!renderHome(model).includes('data-page="files"'));
  assert.ok(!renderHome({ ...model, page: "files" }).includes('class="vault"'));
  assert.ok(
    renderHome({ ...model, files: true }).includes('data-page="files"'),
  );
});

test("the vault escapes notes and never changes their case", () => {
  const content = '---\ntype: MEETING\n---\n# <img onerror="x">\nNASA PLAN\n';
  const vault = {
    dir: "",
    list: { folders: ["<b>"], files: ["API NOTES.md"] },
    file: { path: "API NOTES.md", content, updated: "2026-12-08T09:00:00Z" },
    draft: content,
    mode: "read",
  };
  const html = renderHome({
    ...model,
    files: true,
    page: "files",
    letterCase: "sentence",
    vault,
  });
  assert.ok(html.includes("NASA PLAN") && html.includes("API NOTES.md"));
  assert.ok(html.includes("MEETING"));
  assert.ok(!html.includes("<img") && !html.includes("<b></span>"));
  const editing = renderHome({
    ...model,
    files: true,
    page: "files",
    vault: { ...vault, mode: "edit", draft: `${content}more` },
  });
  assert.ok(editing.includes("</textarea>") && editing.includes("Not saved"));
  assert.ok(!editing.includes("<img"));
});

test("Meetings is the app's, records only when minutes is installed, and escapes what was said", () => {
  assert.ok(!renderHome(model).includes('data-page="meetings"'));
  const page = (meet) =>
    renderHome({ ...model, meetings: true, page: "meetings", meet });
  assert.match(page({ state: { installed: false } }), /disabled>Record</);
  assert.match(
    page({ state: { installed: true, recording: true, seconds: 65 } }),
    /1:05.*Stop/,
  );
  const html = page({
    list: [],
    meeting: {
      id: "a.md",
      title: "<img>",
      transcript: [{ speaker: "", time: "", text: "<script>" }],
      decisions: [],
      actions: [],
    },
  });
  assert.ok(!html.includes("<img>") && !html.includes("<script>"));
  assert.ok(!html.includes("<aside"), "no empty side panel");
});
