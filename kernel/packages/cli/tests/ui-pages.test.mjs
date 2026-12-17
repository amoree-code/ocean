// The shared UI's pages (packages/ui/src/render.js): the side nav, and what each page draws.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = (name) =>
  readFileSync(new URL(`../../ui/src/${name}`, import.meta.url), "utf8");

const { renderHome, PAGES, orbitArrange, orbitLayout } = new Function(
  "ORB",
  `${source("risk.js")}\n${source("charts.js")}\n${source("vault.js")}\n${source("meetings.js")}\n${source("tide.js")}\n${source("obsidian-home.js")}\n${source("pages.js")}\n${source("render.js")}\nreturn { renderHome, PAGES, orbitArrange, orbitLayout };`,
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
  // Obsidian has every page but the app's own (Connections, Skills, Tools); the app has all.
  const faces = [
    [{}, Object.keys(PAGES).filter((id) => PAGES[id].face !== "app")],
    [{ app: {} }, Object.keys(PAGES)],
  ];
  for (const [face, pages] of faces) {
    for (const page of pages) {
      const html = renderHome({
        ...model,
        ...face,
        files: true,
        meetings: true,
        page,
      });
      for (const id of pages)
        assert.ok(
          html.includes(`data-page="${id}"`),
          `${page}: no ${id} entry`,
        );
      assert.equal(html.match(/aria-current="page"/g).length, 1);
      assert.match(
        html,
        new RegExp(`data-page="${page}" [^>]*aria-current="page"`),
      );
    }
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

test("the app's Home is the orbit; Obsidian keeps the panels", () => {
  const app = {
    ...model,
    app: { askKeys: "⌃⌥K", talkKeys: "⌃⌥V" },
    profiles: [{ name: "developer" }, { name: "researcher" }],
  };
  const html = renderHome(app);
  assert.equal(html.match(/class="planet"/g).length, 12);
  assert.match(html, /data-page="links"/);
  assert.match(html, /Ask Ocean to do anything[\s\S]*⌃⌥K/);
  assert.match(html, /data-act="approve" data-id="a1"/);
  assert.deepEqual(panels(html), []);

  const spend = renderHome({ ...app, orbit: { open: "spend" } });
  assert.match(spend, /data-orbit="open:spend" aria-pressed="true"/);
  assert.match(spend, /Cost report unavailable/);
  assert.ok(!spend.includes('data-act="approve"'));

  const obsidian = renderHome(model);
  assert.ok(!obsidian.includes('data-page="links"'));
  assert.ok(!obsidian.includes("planet"));
  assert.ok(panels(obsidian).length > 0);
});

test("the owner arranges the orbit's cards, and an area opens full screen", () => {
  const first = orbitLayout().shown;
  assert.equal(first.length, 12);
  assert.deepEqual(
    orbitLayout(orbitArrange(undefined, "spend", { onto: "need" })).shown[0],
    "spend",
  );
  assert.equal(
    orbitLayout(orbitArrange(undefined, "need", { by: 1 })).shown[1],
    "need",
  );
  const without = orbitArrange(undefined, "meet", { hide: true });
  assert.ok(!orbitLayout(without).shown.includes("meet"));
  assert.deepEqual(
    orbitLayout(orbitArrange(without, "meet", { hide: false })).shown,
    first,
  );
  // A card a newer version adds still shows; one it no longer has is dropped.
  assert.deepEqual(
    orbitLayout({ order: ["gone", "spend"] }).shown.slice(0, 2),
    ["spend", "need"],
  );
  let one = {};
  for (const id of first) one = orbitArrange(one, id, { hide: true });
  assert.equal(orbitLayout(one).shown.length, 1);

  const app = { ...model, app: {}, home: without };
  assert.equal(renderHome(app).match(/class="planet"/g).length, 11);
  const arranging = renderHome({ ...app, orbit: { arrange: true } });
  assert.match(arranging, /data-orbit="show:meet"/);
  assert.equal(arranging.match(/data-orbit="hide:/g).length, 11);
  const full = renderHome({ ...app, orbit: { full: true, open: "spend" } });
  assert.match(full, /class="orbit full"/);
  assert.match(full, /data-orbit="full:off">Close/);
  assert.ok(!full.includes('class="planet"'));

  // One side bar on every page; it folds only when the owner folds it.
  const side = (m) => m.match(/<nav class="nav[^"]*"[\s\S]*?<\/nav>/)[0];
  assert.match(side(renderHome(app)), /class="nav app"/);
  assert.match(
    side(renderHome({ ...app, rail: true })),
    /class="nav app rail"/,
  );
  assert.match(side(renderHome({ ...app, page: "work" })), /data-lo="rail"/);
});

test("a run silent for a day is stuck, on Work and on the app's Home", () => {
  const at = (hours) => new Date(model.now - hours * 36e5).toISOString();
  const run = (runId, hours) => ({
    runId,
    state: "running",
    source: "ask",
    startedAt: at(hours),
    updatedAt: at(hours),
  });
  const runs = { runs: [run("aaaaaaaa-1111", 1), run("bbbbbbbb-2222", 50)] };
  const work = renderHome({ ...model, runs, page: "work" });
  assert.match(work, /Running now · 1 · 1 stuck/i);
  assert.match(work, /ask · bbbbbbbb</i);
  assert.ok(!work.includes("bbbbbbbb-2222"));
  const home = renderHome({
    ...model,
    runs,
    app: {},
    orbit: { open: "run" },
  });
  assert.match(home, /1 look stuck/);
});

test("Obsidian's Home is the flat one: tiles, needs you, projects, recent notes, real numbers only", () => {
  const now = model.now;
  const obsidian = {
    ...model,
    app: { ask: false, askKeys: "", talkKeys: "" },
    queue: {
      items: [
        {
          actionId: "a1",
          action: { op: "send_email", target: "<b>x</b>", reversible: true },
        },
        {
          actionId: "a2",
          action: { op: "delete", target: "branches", reversible: false },
        },
      ],
    },
    tasks: [
      {
        id: "T-1",
        title: "a",
        state: "active",
        project: "Ocean",
        updatedMs: now,
      },
      {
        id: "T-2",
        title: "b",
        state: "in-qa",
        project: "Ocean",
        updatedMs: now,
      },
      {
        id: "T-3",
        title: "c",
        state: "todo",
        project: "Ocean",
        updatedMs: now,
      },
      {
        id: "T-4",
        title: "d",
        state: "done",
        project: "Ocean",
        updatedMs: now - 864e5,
      },
    ],
    done: [
      {
        id: "T-0",
        title: "e",
        state: "done",
        project: "Ocean",
        updatedMs: now - 2 * 864e5,
      },
    ],
    doneCount: 5,
    recent: [
      {
        path: "Design review.md",
        name: "Design <review>",
        mtime: now - 12 * 60000,
      },
      { path: "Old.md", name: "Old", mtime: now - 30 * 3600000 },
      { path: "Older.md", name: "Older", mtime: now - 5 * 864e5 },
    ],
  };
  const html = renderHome(obsidian);
  assert.ok(html.includes('class="ohome"'));
  assert.ok(!html.includes("planet"));
  const tiles = [...html.matchAll(/<b>(\d+)<\/b><small>([^<]+)</g)].map((x) => [
    x[2],
    x[1],
  ]);
  assert.deepEqual(tiles, [
    ["Active", "1"],
    ["In QA", "1"],
    ["To do", "1"],
    ["Done", "6"],
  ]);
  // A reversible action is approved here; one that cannot be undone is read first.
  assert.match(html, /data-act="approve" data-id="a1"/);
  assert.ok(!html.includes('data-act="approve" data-id="a2"'));
  assert.match(
    html,
    /<button type="button" class="tbtn" data-page="approvals">Review/,
  );
  assert.ok(!html.includes("<b>x</b>"));
  // Projects count done of all; notes are dated and escaped, and open on click.
  assert.match(html, /Ocean[\s\S]*width:40%[\s\S]*2 of 5/);
  assert.match(
    html,
    /data-open="Design review.md"[\s\S]*Design &lt;review&gt;[\s\S]*12 minutes ago/,
  );
  assert.match(html, /Old<[\s\S]*Yesterday/);
  assert.match(html, /5 days ago/);
  assert.match(html, /data-tp="askhome"/);

  // Nothing to show says so instead of drawing an empty chart.
  const calm = renderHome({
    ...model,
    app: { ask: false },
    queue: { items: [] },
  });
  assert.match(calm, /Nothing is waiting for you/);
  assert.match(calm, /No task done in the last 14 days/);
  assert.match(calm, /No project in the vault yet/);
  assert.match(calm, /No note yet/);
  assert.ok(!calm.includes('class="area"'));
});
