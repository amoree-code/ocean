import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

// packages/ui is an ES module package, so read the plain script and run it as CommonJS.
function load() {
  const module = { exports: {} };
  new Function(
    "module",
    readFileSync(
      new URL("../../ui/src/shared-settings.js", import.meta.url),
      "utf8",
    ),
  )(module);
  return module.exports;
}
// T-348 S6: the rule both faces use to merge their copy with the service's.
const S = load();

test("plan: first read shares what only this face has, pulls the rest", () => {
  const out = S.plan({
    local: { "appearance.theme": "dark", "ai.enabled": false },
    remote: {
      "appearance.letterCase": "sentence",
    },
    first: true,
  });
  assert.deepEqual(out.push, {
    "appearance.theme": "dark",
    "ai.enabled": false,
  });
  assert.deepEqual(out.pull, { "appearance.letterCase": "sentence" });
});

test("plan: after the first read a missing remote id is a reset", () => {
  const out = S.plan({
    local: { "appearance.theme": "dark" },
    remote: {},
    first: false,
  });
  assert.deepEqual(out.push, {});
  assert.deepEqual(out.pull, { "appearance.theme": null });
});

test("plan: equal copies do nothing, and the store wins on a conflict", () => {
  const same = { "appearance.theme": "paper" };
  assert.deepEqual(S.plan({ local: same, remote: { ...same }, first: true }), {
    pull: {},
    push: {},
  });
  const out = S.plan({
    local: { "appearance.theme": "dark" },
    remote: { "appearance.theme": "paper" },
    first: true,
  });
  assert.deepEqual(out, { pull: { "appearance.theme": "paper" }, push: {} });
});

test("valid and nonDefault keep only known ids with allowed values", () => {
  assert.equal(S.valid("appearance.theme", "paper"), true);
  assert.equal(S.valid("appearance.theme", "neon"), false);
  assert.equal(S.valid("ai.enabled", "true"), false);
  assert.equal(S.valid("language", "ar"), false);
  const values = {
    "appearance.theme": "auto",
    "ai.enabled": false,
    x: 1,
    "appearance.letterCase": "bad",
  };
  assert.deepEqual(
    S.nonDefault((id) => values[id]),
    { "ai.enabled": false },
  );
});

test("plugin data adapters: theme and letter case stay where the core reads them", () => {
  const data = {
    theme: "contrast",
    letterCase: "sentence",
    shared: { "ai.enabled": false },
  };
  assert.deepEqual(S.fromData(data), {
    "appearance.theme": "contrast",
    "ai.enabled": false,
  });
  S.intoData(data, "appearance.theme", "paper");
  S.intoData(data, "appearance.reduceMotion", true);
  S.intoData(data, "ai.enabled", null);
  S.intoData(data, "language", "ar");
  assert.equal(data.theme, "paper");
  assert.deepEqual(data.shared, { "appearance.reduceMotion": true });
  assert.equal("language" in data, false);
  S.intoData(data, "appearance.theme", null);
  assert.equal(data.theme, "auto");
});

test("remoteOf reads a service reply and drops invalid values", () => {
  assert.equal(S.remoteOf({ ok: false }), null);
  assert.equal(S.remoteOf({ ok: true, json: { values: {} } }), null);
  assert.deepEqual(
    S.remoteOf({
      ok: true,
      json: {
        rev: 3,
        values: { "appearance.theme": "neon", "ai.enabled": false },
      },
    }),
    { rev: 3, values: { "ai.enabled": false } },
  );
});

// ---- the app's side: the registry agrees, and the sync loop behaves ----
const App = createRequire(import.meta.url)("../web/settings-core.js");
const Sync = createRequire(import.meta.url)("../web/settings-sync.js");

test("every shared id exists in the app registry with the same default and choices", () => {
  for (const id of S.IDS) {
    const def = App.byId[id];
    assert.ok(def, id);
    assert.deepEqual(def.default, S.DEFAULTS[id], id);
    if (S.CHOICES[id])
      assert.deepEqual(
        def.options.map((o) => o.value).sort(),
        [...S.CHOICES[id]].sort(),
        id,
      );
  }
});

function face(initial = {}) {
  const store = { rev: 0, values: {} };
  const state = { values: { ...initial }, applied: [], posts: [] };
  const request = async (path, method, body) => {
    if (method === "GET") return { ok: true, status: 200, json: { ...store } };
    state.posts.push(body);
    for (const c of body.changes) {
      if (c.value === null) delete store.values[c.id];
      else store.values[c.id] = c.value;
    }
    store.rev += 1;
    return { ok: true, status: 200, json: { ...store } };
  };
  const sync = Sync.create({
    shared: S,
    request,
    values: () => state.values,
    apply: async (id, value) => {
      state.applied.push([id, value]);
      if (value === null) delete state.values[id];
      else state.values[id] = value;
    },
  });
  return { store, state, sync };
}

test("sync: the first pull shares what the store lacks, later pulls follow the store", async () => {
  const f = face({ "appearance.theme": "dark" });
  await f.sync.pull();
  assert.deepEqual(f.store.values, { "appearance.theme": "dark" });
  assert.deepEqual(f.state.applied, []);
  // The other face changes and resets something.
  f.store.values["ai.enabled"] = false;
  delete f.store.values["appearance.theme"];
  f.store.rev += 1;
  await f.sync.pull();
  assert.deepEqual(f.state.applied.sort(), [
    ["ai.enabled", false],
    ["appearance.theme", null],
  ]);
  assert.deepEqual(f.state.values, { "ai.enabled": false });
  // Nothing new: no applies, no posts beyond the first.
  const posts = f.state.posts.length;
  await f.sync.pull();
  assert.equal(f.state.posts.length, posts);
});

test("sync: an owner change is sent once, and a pulled change is not sent back", async () => {
  const f = face();
  await f.sync.pull();
  f.state.values["appearance.reduceMotion"] = true;
  await f.sync.pushChanges();
  assert.deepEqual(f.state.posts.at(-1), {
    changes: [{ id: "appearance.reduceMotion", value: true }],
  });
  const count = f.state.posts.length;
  await f.sync.pushChanges();
  await f.sync.pull();
  assert.equal(f.state.posts.length, count);
  // Back to the default is sent as a reset.
  delete f.state.values["appearance.reduceMotion"];
  await f.sync.pushChanges();
  assert.deepEqual(f.state.posts.at(-1), {
    changes: [{ id: "appearance.reduceMotion", value: null }],
  });
  assert.deepEqual(f.store.values, {});
});

test("sync: a service that is down changes nothing and does not throw", async () => {
  const sync = Sync.create({
    shared: S,
    request: async () => {
      throw new Error("down");
    },
    values: () => ({ "appearance.theme": "dark" }),
    apply: async () => assert.fail("applied"),
  });
  await sync.pull();
  await sync.pushChanges();
});
