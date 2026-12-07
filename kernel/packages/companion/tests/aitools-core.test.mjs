import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const { clientState, connectable, outcome, connectorGaps } = createRequire(
  import.meta.url,
)("../web/aitools-core.js");

const row = {
  tier: "supported",
  wired: true,
  status: "current",
  trigger: "hook",
  triggered: "yes",
};

test("a client is connected only when its entry and trigger are in place", () => {
  assert.equal(clientState(row), "connected");
  assert.equal(clientState({ ...row, triggered: "partial" }), "repair");
  assert.equal(clientState({ ...row, status: "change" }), "repair");
  assert.equal(clientState({ ...row, watcher: "change" }), "repair");
  assert.equal(clientState({ ...row, watcher: "current" }), "connected");
  assert.equal(clientState({ ...row, watcher: null }), "connected");
  assert.equal(clientState({ ...row, wired: false }), "off");
  assert.equal(clientState({ ...row, tier: "context-file" }), "unsupported");
  // A client that only has instructions and has been quiet is not broken.
  assert.equal(
    clientState({ ...row, trigger: "instructions", triggered: "no" }),
    "connected",
  );
});

test("first run offers only the clients that are off or need repair", () => {
  const rows = [
    { ...row, client: "a" },
    { ...row, client: "b", wired: false },
    { ...row, client: "c", status: "change" },
    { ...row, client: "d", tier: "context-file" },
  ];
  assert.deepEqual(
    connectable(rows).map((r) => r.client),
    ["b", "c"],
  );
});

test("a connect reply is a success, a rate limit to retry, or a failure with its reason", () => {
  assert.deepEqual(
    outcome({ ok: true, status: 200, json: { batch: "b1", left: ["x"] } }),
    { ok: true, batch: "b1", left: ["x"] },
  );
  assert.deepEqual(outcome({ ok: false, status: 429, json: null }), {
    ok: false,
    retry: true,
  });
  assert.deepEqual(
    outcome({ ok: false, status: 500, json: { error: "Nope" } }),
    { ok: false, error: "Nope" },
  );
  assert.deepEqual(outcome({ ok: false, status: 0, json: null }), {
    ok: false,
    error: "0",
  });
});

test("a gap is a connector in use whose sign-in is provably missing, never one that cannot be checked", () => {
  const list = [
    { id: "a", signedIn: false, usedBy: ["marketing"] },
    { id: "b", signedIn: false, usedBy: [] },
    { id: "c", signedIn: null, usedBy: ["marketing"] },
    { id: "d", signedIn: true, usedBy: ["marketing"] },
    { id: "e", signedIn: false },
  ];
  assert.deepEqual(
    connectorGaps(list).map((c) => c.id),
    ["a"],
  );
});
