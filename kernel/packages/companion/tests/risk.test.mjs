import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const A = require("../web/approvals-core.js");
const R = globalThis.OceanRisk;

const safe = {
  action: {
    reversible: true,
    money: false,
    newRecipient: false,
    confidence: 0.9,
  },
};
const bad = {
  action: {
    reversible: false,
    money: true,
    newRecipient: true,
    confidence: 0.5,
  },
};

test("the dashboard tags come from the shared table", () => {
  assert.deepEqual(
    R.signals(safe).map((s) => [s.label, s.bad]),
    [
      ["REVERSIBLE", false],
      ["NO MONEY", false],
      ["KNOWN RECIPIENT", false],
      ["CONF 0.90", false],
    ],
  );
  assert.deepEqual(
    R.signals(bad).map((s) => [s.label, s.bad]),
    [
      ["IRREVERSIBLE", true],
      ["MONEY", true],
      ["NEW RECIPIENT", true],
      ["CONF 0.50", true],
    ],
  );
});

test("the app's risk lines are the signals the dashboard marks red", () => {
  for (const item of [safe, bad, {}, { action: { reversible: true } }]) {
    const red = R.signals(item).filter((s) => s.bad).length;
    assert.equal(A.risks(item).length, red);
  }
  assert.deepEqual(A.risks(bad), [
    "Cannot be undone",
    "Moves money",
    "New recipient",
    "Low confidence",
  ]);
});

test("a missing confidence is not low, and shows as 0.00", () => {
  const item = { action: { reversible: true } };
  assert.deepEqual(A.risks(item), []);
  assert.equal(R.signals(item)[3].label, "CONF 0.00");
});
