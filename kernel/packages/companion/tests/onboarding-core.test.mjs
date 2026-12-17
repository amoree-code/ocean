import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const S = require("../web/settings-core.js");
const O = require("../web/onboarding-core.js");

test("a fresh install needs onboarding, a completed one does not", () => {
  assert.equal(O.needsOnboarding({}), true);
  assert.equal(
    O.needsOnboarding({ "onboarding.version": O.CURRENT_VERSION }),
    false,
  );
});

test("steps resume: a stored step resolves to the first available one at or after it", () => {
  assert.equal(O.resolveStep(undefined), 0);
  assert.equal(O.resolveStep(2), 2);
  assert.equal(O.resolveStep(4), 6); // voice is not available yet
  assert.equal(O.resolveStep(5), 6); // shortcuts is not available yet; AI tools is
  assert.equal(O.resolveStep(6), 6);
  assert.equal(O.resolveStep(99), 8); // from a newer build: the last step, never past it
  assert.equal(O.resolveStep(-3), 0);
});

test("next and back walk only the available steps and stop at the ends", () => {
  assert.deepEqual(
    O.shown().map((s) => s.id),
    [0, 1, 2, 3, 6, 7, 8],
  );
  assert.equal(O.nextStep(3), 6);
  assert.equal(O.nextStep(6), 7);
  assert.equal(O.prevStep(7), 6);
  assert.equal(O.prevStep(6), 3);
  assert.equal(O.prevStep(0), 0);
  assert.equal(O.nextStep(8), 8);
  assert.equal(O.isFirst(0), true);
  assert.equal(O.isLast(8), true);
  assert.equal(O.isLast(7), false);
});

test("a preset fills the toggles, leaves other settings alone, and records itself", () => {
  const before = { "appearance.textSize": 120 };
  const after = O.applyPreset(before, "everything");
  assert.equal(S.settingValue(after, "voice.listen"), true);
  assert.equal(S.settingValue(after, "approvals.banner"), true);
  assert.equal(S.settingValue(after, "appearance.textSize"), 120);
  assert.equal(S.settingValue(after, "onboarding.preset"), "everything");
  // The login item is a system change: a preset never writes it by itself.
  assert.equal("general.startOnLogin" in after, false);
  assert.deepEqual(O.presetSystemValues("everything"), {
    "general.startOnLogin": true,
  });
});

test("every preset value is a real, valid setting", () => {
  for (const p of O.PRESETS) {
    for (const [id, v] of Object.entries({ ...p.values, ...p.system })) {
      assert.ok(S.byId[id], `${p.id}: unknown setting ${id}`);
      assert.notEqual(S.coerce(S.byId[id], v), undefined, `${p.id}: bad ${id}`);
    }
  }
  assert.equal(O.PRESETS.filter((p) => p.suggested).length, 1);
});

test("withChanges drops defaults and ignores unknown or invalid values", () => {
  const next = O.withChanges(
    { "appearance.theme": "paper" },
    { "appearance.theme": "auto", "nope.x": 1, "appearance.textSize": "huge" },
  );
  assert.deepEqual(next, {});
});

test("onboarding state is local: not exported, not imported, kept by a reset", () => {
  const values = { "onboarding.version": 1, "appearance.theme": "paper" };
  const exported = JSON.parse(S.exportText(values));
  assert.deepEqual(exported.values, { "appearance.theme": "paper" });
  const imported = S.parseImport(
    JSON.stringify({ schema: 1, values: { "onboarding.version": 0 } }),
  );
  assert.deepEqual(imported.values, {});
  assert.deepEqual(S.localOnly(values), { "onboarding.version": 1 });
});

test("hidden settings never show in search, and the setup action is a button", () => {
  const ids = S.search("", {}, {}).map((d) => d.id);
  assert.equal(ids.includes("onboarding.step"), false);
  assert.equal(ids.includes("voice.speak"), true);
  assert.equal(ids.includes("presence.mode"), true);
  assert.equal(ids.includes("general.setup"), true);
  assert.equal(S.coerce(S.byId["general.setup"], "x"), undefined);
});

test("the summary skips eye details while the eye is off, and marks pending settings", () => {
  const off = O.summary({ "presence.mode": "off" }).map((l) => l.id);
  assert.equal(off.includes("presence.look"), false);
  const on = O.summary({ "presence.mode": "menubar" });
  assert.ok(on.find((l) => l.id === "presence.look"));
  assert.equal(on.find((l) => l.id === "presence.mode").pending, false);
  assert.equal(on.find((l) => l.id === "presence.mode").where, "presence");
  assert.equal(on.find((l) => l.id === "voice.speak").pending, false);
  assert.equal(on.find((l) => l.id === "appearance.theme").where, "appearance");
  assert.equal(on.find((l) => l.id === "appearance.theme").pending, false);
});

test("time settings accept only HH:MM", () => {
  const def = S.byId["approvals.quietFrom"];
  assert.equal(S.coerce(def, "23:30"), "23:30");
  assert.equal(S.coerce(def, "24:00"), undefined);
  assert.equal(S.coerce(def, "7:00"), undefined);
});
