import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const A = require("../web/approvals-core.js");

const live = { connection: "live" };
const a = { actionId: "a", action: {} };
const b = { actionId: "b", action: {} };

test("the card and popover read the hub's lists while the link is live", () => {
  assert.deepEqual(A.fromHub({ queue: [a], running: [{ runId: "r" }] }, live), {
    reachable: true,
    items: [a],
    running: [{ runId: "r" }],
  });
  // Runs not read yet: unknown, not empty.
  assert.equal(A.fromHub({ queue: [], running: null }, live).running, null);
});

test("no list yet, or the link down, reads as not reachable", () => {
  const none = { reachable: false, items: [], running: null };
  assert.deepEqual(A.fromHub({ queue: null, running: null }, live), none);
  assert.deepEqual(
    A.fromHub({ queue: [a], running: [] }, { connection: "offline" }),
    none,
  );
  assert.deepEqual(A.fromHub(null, null), none);
});

test("a decided item leaves at once", () => {
  assert.deepEqual(A.without([a, b], a), [b]);
  assert.deepEqual(A.without([a], b), [a]);
  assert.deepEqual(A.without(null, a), []);
});

test("items waiting at launch do not pop up; later ones do, once", () => {
  const memo = { seen: new Set(), primed: false };
  assert.deepEqual(A.arrivals(memo, null), []); // the hub has not read yet
  assert.equal(memo.primed, false);
  assert.deepEqual(A.arrivals(memo, [a]), []); // the first list: already waiting
  assert.equal(memo.primed, true);
  assert.deepEqual(A.arrivals(memo, [a, b]), [b]);
  assert.deepEqual(A.arrivals(memo, [a, b]), []);
  assert.deepEqual(A.arrivals(memo, [b]), []);
});
