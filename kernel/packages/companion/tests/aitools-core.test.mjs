import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const { clientState } = createRequire(import.meta.url)(
  "../web/aitools-core.js",
);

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
