import assert from "node:assert/strict";
import test from "node:test";
import {
  currentRun,
  listRuns,
  reconcileStaleRuns,
  recordRunState,
  runBoard,
} from "@ocean/work/runs/run-ledger.js";

// T-346 (Phase 4b, increment 1): the run record. Runs are `run_state` events in session_events;
// the fake store keeps the append/list-by-type contract of the real one.

let clock = Date.parse("2026-12-02T10:00:00Z");
function fakeStore() {
  const events = [];
  return {
    events,
    appendEvent(sessionId, type, data) {
      clock += 1000;
      const event = {
        eventId: events.length + 1,
        sessionId,
        type,
        data,
        createdAt: new Date(clock).toISOString(),
      };
      events.push(event);
      return event;
    },
    listEventsByType(types) {
      return events.filter((event) => types.includes(event.type));
    },
  };
}

test("run: the first event names the source; later events keep it and add state", () => {
  const store = fakeStore();
  const first = recordRunState(store, "s1", {
    runId: "r1",
    state: "running",
    source: "schedule",
    profile: "helper",
    taskId: "T-1",
    label: "morning",
  });
  assert.equal(first.source, "schedule");
  assert.equal(first.state, "running");
  const done = recordRunState(store, "s1", {
    runId: "r1",
    state: "done",
    costUsd: 0.02,
  });
  assert.equal(done.state, "done");
  assert.equal(done.source, "schedule");
  assert.equal(done.profile, "helper");
  assert.equal(done.taskId, "T-1");
  assert.equal(done.label, "morning");
  assert.equal(done.costUsd, 0.02);
  assert.equal(done.startedAt, first.startedAt);
  assert.notEqual(done.updatedAt, first.updatedAt);
});

test("run: a first event without a source is refused", () => {
  assert.throws(
    () => recordRunState(fakeStore(), "s1", { runId: "r1", state: "running" }),
    /needs a source/,
  );
});

test("run: every allowed transition works, every other one throws", () => {
  const path = [
    ["queued", "running"],
    ["running", "waiting-approval"],
    ["waiting-approval", "running"],
    ["running", "done"],
  ];
  const store = fakeStore();
  recordRunState(store, "s", { runId: "a", state: "queued", source: "task" });
  for (const [, to] of path)
    assert.equal(
      recordRunState(store, "s", { runId: "a", state: to }).state,
      to,
    );
  // Terminal states are final.
  for (const to of ["running", "queued", "failed", "cancelled"])
    assert.throws(
      () => recordRunState(store, "s", { runId: "a", state: to }),
      /cannot go from done/,
    );
  // queued can be cancelled or skipped; running cannot be skipped.
  for (const to of ["cancelled", "skipped"]) {
    const id = `q-${to}`;
    recordRunState(store, "s", { runId: id, state: "queued", source: "task" });
    assert.equal(
      recordRunState(store, "s", { runId: id, state: to }).state,
      to,
    );
  }
  recordRunState(store, "s", { runId: "r", state: "running", source: "task" });
  assert.throws(
    () => recordRunState(store, "s", { runId: "r", state: "skipped" }),
    /cannot go from running to skipped/,
  );
  assert.throws(
    () => recordRunState(store, "s", { runId: "r", state: "queued" }),
    /cannot go from running to queued/,
  );
});

test("run: failure keeps its reason; the next state clears it", () => {
  const store = fakeStore();
  recordRunState(store, "s", { runId: "r", state: "running", source: "ask" });
  recordRunState(store, "s", {
    runId: "r",
    state: "waiting-approval",
    reason: "money",
  });
  assert.equal(currentRun(store, "r").reason, "money");
  recordRunState(store, "s", { runId: "r", state: "running" });
  assert.equal(currentRun(store, "r").reason, null);
  const failed = recordRunState(store, "s", {
    runId: "r",
    state: "failed",
    reason: "provider exited with code 1",
  });
  assert.equal(failed.reason, "provider exited with code 1");
});

test("run: listRuns filters, sorts newest first, and ignores junk events", () => {
  const store = fakeStore();
  recordRunState(store, "s1", {
    runId: "a",
    state: "running",
    source: "schedule",
    profile: "helper",
  });
  recordRunState(store, "s2", {
    runId: "b",
    state: "running",
    source: "ask",
    profile: "writer",
    taskId: "T-9",
  });
  recordRunState(store, "s3", {
    runId: "c",
    state: "queued",
    source: "workflow",
    parentRunId: "b",
  });
  store.appendEvent("s1", "run_state", "not json");
  store.appendEvent(
    "s1",
    "run_state",
    JSON.stringify({ runId: "x", state: "bogus" }),
  );
  recordRunState(store, "s1", { runId: "a", state: "done" });
  assert.deepEqual(
    listRuns(store).map((run) => run.runId),
    ["a", "c", "b"],
  );
  assert.deepEqual(
    listRuns(store, { source: "ask" }).map((r) => r.runId),
    ["b"],
  );
  assert.deepEqual(
    listRuns(store, { state: "queued" }).map((r) => r.runId),
    ["c"],
  );
  assert.deepEqual(
    listRuns(store, { profile: "helper" }).map((r) => r.runId),
    ["a"],
  );
  assert.deepEqual(
    listRuns(store, { taskId: "T-9" }).map((r) => r.runId),
    ["b"],
  );
  assert.deepEqual(
    listRuns(store, { parentRunId: "b" }).map((r) => r.runId),
    ["c"],
  );
  assert.equal(currentRun(store, "ghost"), null);
});

test("run: the board groups runs into Now / Waiting / Next / Done / Failed", () => {
  const store = fakeStore();
  const make = (id, state, extra = {}) => {
    recordRunState(store, "s", {
      runId: id,
      state: "queued",
      source: "task",
      ...extra,
    });
    if (state !== "queued") {
      if (
        state === "waiting-approval" ||
        state === "running" ||
        state === "done" ||
        state === "failed"
      )
        recordRunState(store, "s", { runId: id, state: "running" });
      if (state !== "running") recordRunState(store, "s", { runId: id, state });
    }
  };
  make("q", "queued");
  make("r", "running");
  make("w", "waiting-approval");
  make("d", "done");
  make("f", "failed");
  make("c", "queued");
  recordRunState(store, "s", { runId: "c", state: "cancelled" });
  const board = runBoard(listRuns(store));
  const ids = (list) => list.map((run) => run.runId).sort();
  assert.deepEqual(ids(board.next), ["q"]);
  assert.deepEqual(ids(board.now), ["r"]);
  assert.deepEqual(ids(board.waiting), ["w"]);
  assert.deepEqual(ids(board.done), ["d"]);
  assert.deepEqual(ids(board.failed), ["c", "f"]);
});

test("reconcileStaleRuns cancels open runs idle past the threshold, leaves live and finished ones", () => {
  const store = fakeStore();
  const open = (id, state = "running") =>
    recordRunState(store, `s-${id}`, { runId: id, state, source: "ask" });
  open("dead");
  open("live");
  open("waiting", "waiting-approval");
  open("finished");
  recordRunState(store, "s-finished", { runId: "finished", state: "done" });
  // Everything above is hours old; this one is recent.
  clock += 5 * 3600 * 1000;
  open("fresh");
  const hour = 3600 * 1000;
  const now = clock;
  const isLive = (run) => run.runId === "live";

  const planned = reconcileStaleRuns(store, 3 * hour, {
    now,
    isLive,
    apply: false,
  });
  assert.deepEqual(planned.map((run) => run.runId).sort(), ["dead", "waiting"]);
  assert.equal(
    currentRun(store, "dead").state,
    "running",
    "a preview writes nothing",
  );

  const closed = reconcileStaleRuns(store, 3 * hour, { now, isLive });
  assert.deepEqual(closed.map((run) => run.runId).sort(), ["dead", "waiting"]);
  assert.equal(currentRun(store, "dead").state, "cancelled");
  assert.match(currentRun(store, "dead").reason, /no end state/);
  assert.equal(currentRun(store, "live").state, "running");
  assert.equal(currentRun(store, "fresh").state, "running");
  assert.equal(currentRun(store, "finished").state, "done");
  assert.equal(
    reconcileStaleRuns(store, 3 * hour, { now, isLive }).length,
    0,
    "idempotent",
  );
  assert.throws(() => reconcileStaleRuns(store, 0), /positive/);
});
