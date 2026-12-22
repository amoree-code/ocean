import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const S = createRequire(import.meta.url)("../web/settings-core.js");

test("defaults apply when nothing is stored", () => {
  assert.equal(S.settingValue({}, "appearance.theme"), "auto");
  assert.equal(S.settingValue({}, "general.openAtLaunch"), true);
  assert.equal(S.isChanged({}, "appearance.theme"), false);
});

test("invalid stored values fall back to the default", () => {
  assert.equal(
    S.settingValue({ "appearance.theme": "neon" }, "appearance.theme"),
    "auto",
  );
  assert.equal(
    S.settingValue({ "appearance.textSize": "big" }, "appearance.textSize"),
    100,
  );
  assert.equal(
    S.settingValue({ "appearance.textSize": 999 }, "appearance.textSize"),
    150,
  );
  assert.equal(
    S.settingValue({ "appearance.textSize": 10 }, "appearance.textSize"),
    80,
  );
});

test("sanitize keeps only known, changed, valid values", () => {
  const { values, dropped } = S.sanitize({
    "appearance.theme": "paper",
    "appearance.reduceMotion": false, // equals the default, not stored
    "nope.unknown": 1,
    "general.dockIcon": "yes", // wrong type
  });
  assert.deepEqual(values, { "appearance.theme": "paper" });
  assert.equal(dropped, 2);
});

test("token overrides accept only hex colours for known tokens", () => {
  const clean = S.coerce(S.byId["appearance.tokens"], {
    paper: "#FFF",
    ink: "red",
    bogus: "#000000",
    dim: "#123456",
  });
  assert.deepEqual(clean, { paper: "#fff", dim: "#123456" });
});

test("export then import round-trips and drops foreign keys", () => {
  const values = {
    "appearance.theme": "contrast",
    "appearance.font.mono": "Menlo",
  };
  const back = S.parseImport(S.exportText(values));
  assert.deepEqual(back.values, values);
  assert.equal(back.dropped, 0);
});

test("import rejects non-settings files and newer schemas", () => {
  assert.ok(S.parseImport("{nope").error);
  assert.ok(S.parseImport('{"hello":1}').error);
  assert.match(S.parseImport('{"schema":2,"values":{}}').error, /schema/);
});

test("contrast uses the WCAG formula", () => {
  assert.equal(Math.round(S.contrast("#000000", "#ffffff")), 21);
  assert.equal(S.contrast("#777777", "#777777"), 1);
  assert.equal(S.contrast("nope", "#fff"), null);
  const r = S.contrast("#767676", "#ffffff"); // the classic 4.54 grey
  assert.ok(r > 4.5 && r < 4.6);
});

test("search matches every word across label, description and keywords", () => {
  const ids = (q, v = {}, o) => S.search(q, v, o).map((d) => d.id);
  assert.ok(ids("dock").includes("general.dockIcon"));
  assert.ok(ids("login").includes("general.startOnLogin"));
  assert.equal(S.settingValue({}, "general.startOnLogin"), false);
  assert.ok(ids("color custom").includes("appearance.tokens"));
  assert.deepEqual(ids("zzzz"), []);
  assert.ok(
    ids("", {}, { category: "general" }).every((i) => i.startsWith("general.")),
  );
  assert.deepEqual(ids("", {}, { changedOnly: true }), []);
  assert.deepEqual(
    ids("", { "appearance.theme": "dark" }, { changedOnly: true }),
    ["appearance.theme"],
  );
});

test("layers: colours, fonts with the shipped fallback, reduced motion", () => {
  const vars = S.layerVars(
    {
      "appearance.tokens": { paper: "#ffffff" },
      "appearance.font.body": "Georgia",
      "appearance.font.mono": '"Fira Code", monospace',
      "appearance.reduceMotion": true,
    },
    { body: "system-ui, sans-serif" },
  );
  assert.equal(vars["--color-paper"], "#ffffff");
  assert.equal(vars["--font-family-body"], '"Georgia", system-ui, sans-serif');
  assert.equal(vars["--font-family-mono"], '"Fira Code", monospace');
  assert.equal(vars["--motion-duration-base"], "0ms");
  assert.deepEqual(S.layerVars({}), {});
});

test("a pack setting also takes an adopted speech server, and nothing else", () => {
  for (const id of ["voice.packArabic", "voice.packEnglish"]) {
    const value = "adopted:io.github.a/listen";
    assert.equal(S.coerce(S.byId[id], value), value);
    for (const bad of ["adopted:", "adopted:A B", "http://x", "large"])
      assert.equal(S.coerce(S.byId[id], bad), undefined, bad);
  }
});
