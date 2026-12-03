import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const K = require("../web/shortcuts-core.js");
const S = require("../web/settings-core.js");

test("normalize orders modifiers, takes aliases and rejects junk", () => {
  assert.equal(
    K.normalize("Command+Alt+Shift+Control+KeyO"),
    "Control+Alt+Shift+Command+KeyO",
  );
  assert.equal(K.normalize("cmd+option+KeyP"), "Alt+Command+KeyP");
  assert.equal(K.normalize(""), "");
  for (const bad of [
    "Command+Command+KeyA",
    "Hyper+KeyA",
    "Command+Escape",
    "Command+",
    3,
    null,
  ])
    assert.equal(K.normalize(bad), undefined, String(bad));
});

test("problem: Shift alone is not a command, disabled is fine", () => {
  assert.equal(K.problem(""), null);
  assert.equal(K.problem("Control+Alt+KeyO"), null);
  assert.equal(
    K.problem("Shift+KeyA"),
    "Add Control, Option or Command to the keys",
  );
  assert.equal(K.problem("KeyA"), "Add Control, Option or Command to the keys");
  assert.equal(K.problem("Command+Backspace"), "Not a key Ocean can use");
});

test("fromEvent reads the physical key and skips a lone modifier", () => {
  const ev = (code, mods = {}) => ({
    code,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...mods,
  });
  assert.equal(
    K.fromEvent(ev("KeyO", { ctrlKey: true, altKey: true })),
    "Control+Alt+KeyO",
  );
  assert.equal(
    K.fromEvent(ev("Comma", { metaKey: true, shiftKey: true })),
    "Shift+Command+Comma",
  );
  assert.equal(K.fromEvent(ev("MetaLeft", { metaKey: true })), null);
  assert.equal(K.fromEvent(ev("ShiftLeft", { shiftKey: true })), null);
});

test("label shows macOS symbols and the Latin key cap", () => {
  assert.equal(K.label("Control+Alt+KeyO"), "⌃⌥O");
  assert.equal(K.label("Command+Comma"), "⌘,");
  assert.equal(K.label("Shift+Command+Digit3"), "⇧⌘3");
  assert.equal(K.label("Control+ArrowUp"), "⌃↑");
  assert.equal(K.label(""), "");
});

test("conflicts look only at other shipped commands", () => {
  const values = {
    toggleDashboard: "Command+KeyJ",
    openSettings: "Command+Comma",
    summon: "Command+KeyJ",
    palette: "Command+KeyJ",
  };
  const bindingFor = (c) => values[c] ?? "";
  assert.deepEqual(K.conflicts("cycleTheme", "Command+KeyJ", bindingFor), [
    "toggleDashboard",
    "summon",
  ]);
  assert.deepEqual(K.conflicts("toggleDashboard", "Command+KeyJ", bindingFor), [
    "summon",
  ]); // the palette does not ship yet, so it is not counted
  assert.deepEqual(K.conflicts("cycleTheme", "", bindingFor), []);
  assert.equal(K.canKeepBoth("cycleTheme", "customize"), true);
  assert.equal(K.canKeepBoth("cycleTheme", "toggleDashboard"), false);
});

test("system names flag known macOS keys", () => {
  assert.equal(K.systemName("Command+Space"), "Spotlight");
  assert.equal(K.systemName("Control+Alt+KeyO"), null);
});

test("registry: one entry per command, unshipped ones hidden, sections by scope", () => {
  for (const c of K.COMMANDS) {
    const d = S.byId[`shortcuts.${c.id}`];
    assert.ok(d, c.id);
    assert.equal(d.type, "shortcut");
    assert.equal(d.default, c.default);
    assert.equal(!!d.hidden, !c.ships, c.id);
    assert.equal(
      d.section,
      c.scope === "global" ? "Anywhere on the Mac" : "In the dashboard",
    );
  }
  const found = S.search("shortcut", {}).map((d) => d.id);
  assert.ok(found.includes("shortcuts.toggleDashboard"));
  assert.ok(found.includes("shortcuts.summon"));
  assert.ok(!found.includes("shortcuts.palette"));
});

test("coerce keeps usable bindings, normalizes, allows off, drops the rest", () => {
  const def = S.byId["shortcuts.toggleDashboard"];
  assert.equal(S.coerce(def, "cmd+alt+KeyD"), "Alt+Command+KeyD");
  assert.equal(S.coerce(def, ""), "");
  assert.equal(S.coerce(def, "Shift+KeyA"), undefined);
  assert.equal(S.coerce(def, true), undefined);
  const { values, dropped } = S.sanitize({
    "shortcuts.openSettings": "Command+KeyK",
    "shortcuts.cycleTheme": "KeyT",
  });
  assert.deepEqual(values, { "shortcuts.openSettings": "Command+KeyK" });
  assert.equal(dropped, 1);
});

test("bindingOf reads the default, an override, and off", () => {
  assert.equal(S.bindingOf({}, "toggleDashboard"), "Control+Alt+KeyO");
  assert.equal(
    S.bindingOf(
      { "shortcuts.toggleDashboard": "Command+F2" },
      "toggleDashboard",
    ),
    "Command+F2",
  );
  assert.equal(
    S.bindingOf({ "shortcuts.openSettings": "" }, "openSettings"),
    "",
  );
});
