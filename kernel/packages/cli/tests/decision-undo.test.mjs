import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { classifyIntent } from "@ocean/context/intent-router.js";
import { PERSONAL_DIR } from "@ocean/core/shared/paths.js";
import {
  buildActionRecord,
  decide,
} from "@ocean/work/runs/decision/decision.js";
import {
  listActions,
  recordDecision,
} from "@ocean/work/runs/decision/ledger.js";
import {
  performUndo,
  saveUndoSnapshot,
} from "@ocean/work/runs/decision/undo.js";
import { runOperation } from "@ocean/work/runs/operations/record-operations.js";
import {
  captureBeforeWrite,
  withWriteCapture,
} from "@ocean/work/runs/operations/write-capture.js";

// T-345 (Phase 4, slice 3b): what an auto action wrote is kept at write time, and undo puts it
// back — unless someone changed the file since, then undo refuses and loses nothing.

const BUDGET = {
  maxFiles: 10,
  maxBytes: 50_000,
  maxChars: 5_000,
  maxOperationCost: 5,
};

async function withRoot(fn) {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-undo-"));
  await mkdir(path.join(root, PERSONAL_DIR), { recursive: true });
  const previous = process.env.OCEAN_ROOT;
  process.env.OCEAN_ROOT = root;
  try {
    return await fn(root);
  } finally {
    if (previous === undefined) delete process.env.OCEAN_ROOT;
    else process.env.OCEAN_ROOT = previous;
  }
}

function fakeStore() {
  const events = [];
  const sessions = new Map();
  return {
    get: (id) => sessions.get(id) ?? null,
    create: (input) => sessions.set(input.sessionId, input),
    appendEvent(sessionId, type, data) {
      events.push({
        eventId: events.length + 1,
        sessionId,
        type,
        data,
        createdAt: new Date().toISOString(),
      });
    },
    listEventsByType: (types) => events.filter((e) => types.includes(e.type)),
  };
}

function autoAction(id, op, target) {
  const store = fakeStore();
  const decision = decide(
    buildActionRecord({ id, profile: "p", op, target, confidence: "high" }),
  );
  assert.equal(decision.route, "auto");
  recordDecision(store, "s1", decision);
  return store;
}

test("capture is silent outside a capture and records the pre-image inside one", () =>
  withRoot(async (root) => {
    const file = path.join(root, "a.md");
    await writeFile(file, "before");
    await captureBeforeWrite(file); // no recorder: nothing happens, nothing throws
    const { captures } = await withWriteCapture(async () => {
      await captureBeforeWrite(file);
      await captureBeforeWrite(file); // second touch of the same file keeps the first
      await captureBeforeWrite(path.join(root, "new.md"));
    });
    assert.deepEqual(captures, [
      { path: file, before: "before" },
      { path: path.join(root, "new.md"), before: null },
    ]);
  }));

test("a real memory.write is captured as a create, and undo removes it", () =>
  withRoot(async (root) => {
    const target = path.join(root, PERSONAL_DIR, "kept-note.md");
    const { value, captures } = await withWriteCapture(() =>
      runOperation("memory.write", classifyIntent("remember this"), BUDGET, {
        cwd: root,
        slug: "kept-note",
        content: "hello",
        approval: { approved: true, operation: "memory.write", target },
      }),
    );
    assert.equal(value.ok, true, value.reason);
    assert.deepEqual(captures, [{ path: target, before: null }]);

    const store = autoAction("auto-memory-1", "memory.write", target);
    await saveUndoSnapshot("auto-memory-1", captures);
    const undone = await performUndo(store, "auto-memory-1", "owner");
    assert.equal(undone.ok, true);
    assert.equal(undone.strategy, "remove-created");
    assert.deepEqual(undone.removed, [path.join(PERSONAL_DIR, "kept-note.md")]);
    await assert.rejects(stat(target));
    assert.equal(listActions(store, Date.now())[0].undo.state, "undone");
  }));

test("undo of an update puts the previous content back", () =>
  withRoot(async (root) => {
    const file = path.join(root, "task.md");
    await writeFile(file, "state: active");
    const { captures } = await withWriteCapture(async () => {
      await captureBeforeWrite(file);
      await writeFile(file, "state: blocked");
    });
    const store = autoAction("auto-update-1", "task.update", file);
    await saveUndoSnapshot("auto-update-1", captures);
    const undone = await performUndo(store, "auto-update-1", "owner");
    assert.equal(undone.ok, true);
    assert.equal(undone.strategy, "restore-previous");
    assert.equal(await readFile(file, "utf8"), "state: active");
  }));

test("undo refuses when the file changed since the action, and stays available", () =>
  withRoot(async (root) => {
    const file = path.join(root, "task.md");
    await writeFile(file, "state: active");
    const { captures } = await withWriteCapture(async () => {
      await captureBeforeWrite(file);
      await writeFile(file, "state: blocked");
    });
    const store = autoAction("auto-changed-1", "task.update", file);
    await saveUndoSnapshot("auto-changed-1", captures);
    await writeFile(file, "state: blocked\nnewer work");
    const undone = await performUndo(store, "auto-changed-1", "owner");
    assert.equal(undone.ok, false);
    assert.equal(undone.status, "refused");
    assert.match(undone.reason, /changed since/);
    assert.equal(await readFile(file, "utf8"), "state: blocked\nnewer work");
    assert.equal(listActions(store, Date.now())[0].undo.state, "available");
  }));

test("undo with no snapshot, an unknown action, or a second undo is refused", () =>
  withRoot(async (root) => {
    const file = path.join(root, "t.md");
    const store = autoAction("auto-nosnap-1", "task.update", file);
    const none = await performUndo(store, "auto-nosnap-1", "owner");
    assert.equal(none.ok, false);
    assert.match(none.reason, /snapshot/i);
    const ghost = await performUndo(store, "ghost-action-1", "owner");
    assert.equal(ghost.status, "missing");

    await writeFile(file, "one");
    const { captures } = await withWriteCapture(async () => {
      await captureBeforeWrite(file);
      await writeFile(file, "two");
    });
    await saveUndoSnapshot("auto-nosnap-1", captures);
    assert.equal((await performUndo(store, "auto-nosnap-1", "o")).ok, true);
    const again = await performUndo(store, "auto-nosnap-1", "o");
    assert.equal(again.ok, false);
    assert.match(again.reason, /Already undone/);
  }));

test("a snapshot never reaches outside the workspace", () =>
  withRoot(async () => {
    const outside = path.join(os.tmpdir(), "ocean-undo-outside.md");
    await writeFile(outside, "x");
    const store = autoAction("auto-outside-1", "task.update", outside);
    await saveUndoSnapshot("auto-outside-1", [{ path: outside, before: "y" }]);
    // The file was skipped at save time, so there is nothing to restore it from.
    const undone = await performUndo(store, "auto-outside-1", "owner");
    assert.equal(undone.ok, true);
    assert.equal(await readFile(outside, "utf8"), "x");
    assert.deepEqual([...undone.restored, ...undone.removed], []);
  }));

test("completing a task and project changes queue: they have no undo yet", () => {
  for (const op of ["task.complete", "project.create", "project.update"]) {
    const decision = decide(
      buildActionRecord({ profile: "p", op, target: "/x", confidence: "high" }),
    );
    assert.equal(decision.route, "queue", op);
    assert.deepEqual(decision.reasons, ["irreversible"], op);
  }
});
