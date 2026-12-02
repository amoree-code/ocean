import assert from "node:assert/strict";
import test from "node:test";
import {
  AUTO_CONFIDENCE_THRESHOLD,
  buildActionRecord,
  confidenceScore,
  decide,
  UNDO_WINDOW_MS,
} from "@ocean/work/runs/decision/decision.js";

// T-345 (Phase 4): the four checks, one test each, plus the undo window and the kill switch.

const NOW = Date.parse("2026-12-02T10:00:00Z");
const act = (over = {}) =>
  buildActionRecord({
    profile: "researcher",
    op: "task.update",
    target: "/tmp/ocean/T-1/task.md",
    confidence: "high",
    now: NOW,
    ...over,
  });

test("a reversible write with high confidence runs on its own and has a 24 h undo", () => {
  const d = decide(act());
  assert.equal(d.route, "auto");
  assert.deepEqual(d.reasons, []);
  assert.equal(d.action.undo.strategy, "restore-previous");
  assert.equal(Date.parse(d.action.undo.expiresAt) - NOW, UNDO_WINDOW_MS);
});

test("a create is undone by removing what it created", () => {
  assert.equal(act({ op: "task.create" }).undo.strategy, "remove-created");
});

test("check 1: a command is irreversible unless the caller declares otherwise", () => {
  const d = decide(act({ op: "execute.command" }));
  assert.equal(d.route, "queue");
  assert.deepEqual(d.reasons, ["irreversible"]);
  const revertible = decide(act({ op: "execute.command", reversible: true }));
  assert.equal(revertible.route, "auto");
  assert.equal(revertible.action.undo.strategy, "revert-command");
});

test("check 2: money queues even when everything else is safe", () => {
  assert.deepEqual(decide(act({ money: true })).reasons, ["money"]);
});

test("check 3: a new outside recipient queues", () => {
  assert.deepEqual(decide(act({ newRecipient: true })).reasons, [
    "new-recipient",
  ]);
});

test("check 4: confidence below 0.8 queues, at 0.8 it passes", () => {
  assert.deepEqual(decide(act({ confidence: "medium" })).reasons, [
    "low-confidence",
  ]);
  assert.equal(decide(act({ confidence: 0.79 })).route, "queue");
  assert.equal(
    decide(act({ confidence: AUTO_CONFIDENCE_THRESHOLD })).route,
    "auto",
  );
});

test("every failed check is listed, not just the first", () => {
  const d = decide(
    act({
      op: "execute.command",
      money: true,
      newRecipient: true,
      confidence: "low",
    }),
  );
  assert.deepEqual(d.reasons, [
    "irreversible",
    "money",
    "new-recipient",
    "low-confidence",
  ]);
});

test("reads and provider calls are reversible with nothing to undo", () => {
  for (const op of ["task.get", "memory.search", "provider.invoke"]) {
    const d = decide(act({ op }));
    assert.equal(d.route, "auto", op);
    assert.equal(d.action.undo, null, op);
  }
});

test("a write whose undo plan is missing is queued as irreversible", () => {
  const record = { ...act(), undo: null };
  assert.deepEqual(decide(record).reasons, ["irreversible"]);
});

test("the kill switch queues everything, reads included", () => {
  assert.deepEqual(decide(act({ op: "task.get" }), { paused: true }).reasons, [
    "paused",
  ]);
});

test("confidence is clamped and non-numbers score zero", () => {
  assert.equal(confidenceScore(5), 1);
  assert.equal(confidenceScore(-1), 0);
  assert.equal(confidenceScore(Number.NaN), 0);
  assert.equal(confidenceScore("high"), 0.9);
});
