import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const A = require("../web/approvals-core.js");

const at = (hh, mm) => new Date(2026, 11, 3, hh, mm);
const settings = (over) => (id) =>
  ({
    "approvals.card": true,
    "approvals.banner": false,
    "approvals.quiet": false,
    "approvals.quietFrom": "22:00",
    "approvals.quietTo": "07:00",
    ...over,
  })[id];

test("quiet hours wrap past midnight and equal ends mean none", () => {
  assert.equal(A.inQuiet(at(23, 0), "22:00", "07:00"), true);
  assert.equal(A.inQuiet(at(6, 59), "22:00", "07:00"), true);
  assert.equal(A.inQuiet(at(7, 0), "22:00", "07:00"), false);
  assert.equal(A.inQuiet(at(13, 0), "12:00", "14:00"), true);
  assert.equal(A.inQuiet(at(14, 0), "12:00", "14:00"), false);
  assert.equal(A.inQuiet(at(13, 0), "12:00", "12:00"), false);
  assert.equal(A.inQuiet(at(13, 0), "bad", "14:00"), false);
  assert.equal(A.minutes("24:00"), null);
});

test("route: card first, banner as the fallback, quiet holds both", () => {
  assert.equal(A.route(settings({}), at(12, 0)), "card");
  assert.equal(
    A.route(
      settings({ "approvals.card": false, "approvals.banner": true }),
      at(12, 0),
    ),
    "banner",
  );
  assert.equal(
    A.route(settings({ "approvals.card": false }), at(12, 0)),
    "none",
  );
  assert.equal(
    A.route(settings({ "approvals.quiet": true }), at(23, 0)),
    "none",
  );
  assert.equal(
    A.route(settings({ "approvals.quiet": true }), at(12, 0)),
    "card",
  );
});

test("risk and the confirm level", () => {
  const safe = { action: { reversible: true, confidence: 0.9 } };
  const money = { action: { reversible: true, money: true } };
  const final = { action: { reversible: false } };
  const unsure = { action: { reversible: true, confidence: 0.5 } };
  assert.deepEqual(A.risks(safe), []);
  assert.deepEqual(A.risks(money), ["Moves money"]);
  assert.ok(A.risky(final) && A.risky(unsure));
  assert.equal(A.needsConfirm("risky", safe), false);
  assert.equal(A.needsConfirm("risky", money), true);
  assert.equal(A.needsConfirm("never", money), false);
  assert.equal(A.needsConfirm("always", safe), true);
  assert.equal(A.needsConfirm(undefined, final), true);
});

test("fresh reports each id once, in queue order", () => {
  const seen = new Set();
  const q = (...ids) => ids.map((actionId) => ({ actionId }));
  assert.deepEqual(
    A.fresh(seen, q("a", "b")).map((i) => i.actionId),
    ["a", "b"],
  );
  assert.deepEqual(
    A.fresh(seen, q("b", "c")).map((i) => i.actionId),
    ["c"],
  );
  assert.deepEqual(A.fresh(seen, [{}, null]), []);
});

test("describe and askStep", () => {
  const d = A.describe({
    actionId: "x",
    action: { op: "send", target: "t", profile: "p", reversible: true },
  });
  assert.deepEqual(d, { id: "x", title: "send → t", profile: "p", risks: [] });
  assert.equal(A.describe({ actionId: "y" }).title, "y");
  assert.deepEqual(
    A.askStep({
      ok: false,
      status: 428,
      json: { profile: "work", why: ["a", "b"] },
    }),
    {
      kind: "confirm",
      profile: "work",
      why: "a; b",
    },
  );
  assert.equal(
    A.askStep({ ok: true, status: 200, json: { status: "completed" } }).kind,
    "done",
  );
  assert.equal(
    A.askStep({ ok: false, status: 0 }).message,
    "Ocean is not reachable",
  );
  assert.equal(
    A.askStep({ ok: false, status: 400, json: { error: "Invalid profile" } })
      .message,
    "Invalid profile",
  );
  assert.equal(A.cleanPrompt("   "), null);
  assert.equal(A.cleanPrompt("x".repeat(9000)).length, A.PROMPT_MAX);
});
