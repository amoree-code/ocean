import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const S = require("../web/settings-core.js");
const O = require("../web/onboarding-core.js");
const I = require("../web/i18n.js");
const AR = require("../web/strings-ar.js");
const K = require("../web/shortcuts-core.js");

// Every string a user can read in a translated screen: the registry, the setup flow's data, and
// each literal passed to T("...") in the UI files.
export function uiStrings() {
  const out = new Set();
  const add = (x) => x && out.add(x);
  for (const c of S.CATEGORIES) add(c.label);
  for (const t of S.TOKENS) add(t.label);
  for (const d of S.REGISTRY) {
    if (d.category === "onboarding") continue; // hidden setup bookkeeping, never shown
    if (d.type === "shortcut" && d.hidden) continue; // a command whose slice has not landed
    for (const x of [
      d.label,
      d.description,
      d.section,
      d.button,
      d.placeholder,
    ])
      add(x);
    for (const o of d.options || []) add(o.label);
  }
  for (const p of O.PRESETS) {
    add(p.name);
    add(p.info);
  }
  for (const l of ["On", "Off"]) add(l);
  // The recorder shows these through T(variable): the problems and the macOS shortcut names.
  for (const b of ["KeyA", "Command+Nope"]) add(K.problem(b));
  for (const name of Object.values(K.SYSTEM)) add(name);
  // Shown through T(variable) in the approval card and the summon bar.
  const A = require("../web/approvals-core.js");
  for (const r of A.risks({
    action: { money: true, newRecipient: true, confidence: 0 },
  }))
    add(r);
  add(A.askStep({ ok: false, status: 0 }).message);
  add(A.askStep({ ok: false, status: 409, json: { off: true } }).message);
  for (const r of [
    { ok: true, op: "approve" },
    { ok: true, op: "reject" },
    { ok: false, op: "approve", error: null },
  ])
    add(A.decideNote(r).text);
  // The eye's states and bubbles, shown through T(variable).
  const P = require("../web/presence-core.js");
  for (const label of Object.values(P.LABELS)) add(label);
  // Client states, shown through T(variable).
  const states = require("../web/aitools-core.js").LABELS;
  for (const label of Object.values(states)) add(label);
  // Talk errors, shown through T(variable).
  for (const m of require("../web/talk-core.js").MESSAGES) add(m);
  // Sent by voice.rs and shown through T(variable).
  add("The speech server did not answer.");
  // A voice pack's label, from voice.rs.
  add("Speech detector");
  const live = { connection: "live" };
  for (const b of [
    P.bubbleForHub({ ...live, needs_you: 0 }, { ...live, needs_you: 1 }),
    P.bubbleForHub({ ...live, needs_you: 0 }, { ...live, needs_you: 2 }),
    P.bubbleForHub(live, { connection: "offline" }),
    P.bubbleForRun({ state: "done" }),
    P.bubbleForRun({ state: "failed" }),
  ])
    add(b.text);
  for (const file of [
    "settings-ui.js",
    "onboarding-ui.js",
    "summon-ui.js",
    "card-ui.js",
    "eye-ui.js",
    "eyepop-ui.js",
    "glow-ui.js",
    "widget-ui.js",
    "main.js",
    "aitools-ui.js",
  ]) {
    const src = readFileSync(
      new URL(`../web/${file}`, import.meta.url),
      "utf8",
    );
    for (const m of src.matchAll(/\bT\(\s*"((?:[^"\\]|\\.)*)"/g))
      add(JSON.parse(`"${m[1]}"`));
  }
  return [...out];
}

// Names that read the same in every language, or are shown in their own language already.
const SAME = new Set(["English", "العربية", "OK", "Info"]);

test("every UI string has an Arabic entry", () => {
  const missing = uiStrings().filter((s) => !SAME.has(s) && !(s in AR));
  assert.deepEqual(missing, []);
});

test("the Arabic table has no stale entries", () => {
  const known = new Set(uiStrings());
  const stale = Object.keys(AR).filter((k) => !known.has(k));
  assert.deepEqual(stale, []);
});

test("placeholders survive translation", () => {
  for (const [en, ar] of Object.entries(AR)) {
    const a = (en.match(/\{\d+\}/g) || []).sort();
    const b = (ar.match(/\{\d+\}/g) || []).sort();
    assert.deepEqual(b, a, en);
  }
});

test("T translates, fills placeholders, and falls back to English", () => {
  I.setLang("en");
  assert.equal(I.T("Step {0} of {1}", 2, 6), "Step 2 of 6");
  assert.equal(I.dir(), "ltr");
  I.setLang("ar");
  assert.equal(I.dir(), "rtl");
  assert.equal(I.T("Back"), AR.Back);
  assert.match(I.T("Step {0} of {1}", 2, 6), /2/);
  assert.equal(I.T("A string nobody translated"), "A string nobody translated");
  I.setLang("xx");
  assert.equal(I.lang, "en");
});

test("Arabic text carries no Latin letters except fixed names", () => {
  const ALLOWED = /Ocean|macOS|AA|CSS|ocean service|ocean|Dock|HH|Mac|OK/g;
  for (const [en, ar] of Object.entries(AR)) {
    const stripped = ar.replace(/\{\d+\}/g, "").replace(ALLOWED, "");
    assert.doesNotMatch(stripped, /[A-Za-z]/, `${en} -> ${ar}`);
  }
});
