import assert from "node:assert/strict";
import test from "node:test";
import {
  buildActionRecord,
  decide,
} from "@ocean/work/runs/decision/decision.js";
import {
  approvedGrant,
  listActions,
  listQueue,
  recordDecision,
  resolveQueued,
  undoAction,
} from "@ocean/work/runs/decision/ledger.js";
import {
  computeScopeHash,
  consentStateOf,
} from "@ocean/work/runs/operations/write-guard.js";

// T-345 (Phase 4, slice 2): queue, approval -> grant, action log and 24 h undo, all as
// session_events. The fake store keeps the same append/list-by-type contract as the real one.

const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-02T10:00:00Z");

function fakeStore() {
  const events = [];
  return {
    events,
    appendEvent(sessionId, type, data) {
      const event = {
        eventId: events.length + 1,
        sessionId,
        type,
        data,
        createdAt: new Date(T0).toISOString(),
      };
      events.push(event);
      return event;
    },
    listEventsByType(types) {
      return events.filter((event) => types.includes(event.type));
    },
  };
}

const make = (over = {}) =>
  buildActionRecord({
    profile: "researcher",
    op: "task.update",
    target: "/tmp/ocean/T-1/task.md",
    identifier: "T-1",
    projectId: "ocean",
    confidence: "high",
    now: T0,
    ...over,
  });

test("auto goes to the action log, the rest to the queue", () => {
  const store = fakeStore();
  recordDecision(store, "s1", decide(make({ id: "a" })));
  recordDecision(store, "s1", decide(make({ id: "b", money: true })));
  assert.deepEqual(
    listActions(store, T0).map((item) => item.actionId),
    ["a"],
  );
  const queue = listQueue(store);
  assert.deepEqual(
    queue.map((item) => item.actionId),
    ["b"],
  );
  assert.deepEqual(queue[0].reasons, ["money"]);
});

test("approving a queued action returns a grant bound to its exact scope", () => {
  const store = fakeStore();
  const action = make({ id: "q", money: true });
  recordDecision(store, "s1", decide(action));
  const result = resolveQueued(store, "q", "approved", "owner", { now: T0 });
  assert.equal(result.ok, true);
  assert.equal(result.grant.sessionId, "s1");
  assert.equal(result.grant.action, "task.update");
  assert.equal(
    result.grant.scopeHash,
    computeScopeHash({
      action: "task.update",
      target: action.target,
      identifier: "T-1",
      projectId: "ocean",
    }),
  );
  assert.equal(consentStateOf(result.grant, T0), "granted");
  assert.equal(approvedGrant(store, "q").grantId, result.grant.grantId);
  assert.deepEqual(listQueue(store), []);
});

test("a rejection leaves no grant and a second resolution is refused", () => {
  const store = fakeStore();
  recordDecision(store, "s1", decide(make({ id: "q", newRecipient: true })));
  const rejected = resolveQueued(store, "q", "rejected", "owner");
  assert.deepEqual(rejected, { ok: true, grant: null });
  assert.equal(approvedGrant(store, "q"), null);
  const again = resolveQueued(store, "q", "approved", "owner");
  assert.deepEqual(again, { ok: false, reason: "Already resolved" });
  assert.equal(approvedGrant(store, "q"), null);
});

test("resolving an unknown or auto action fails", () => {
  const store = fakeStore();
  recordDecision(store, "s1", decide(make({ id: "auto" })));
  assert.equal(resolveQueued(store, "auto", "approved", "owner").ok, false);
  assert.equal(resolveQueued(store, "nope", "approved", "owner").ok, false);
});

test("undo works once inside 24 h, then the state says undone", () => {
  const store = fakeStore();
  recordDecision(store, "s1", decide(make({ id: "a" })));
  assert.equal(listActions(store, T0 + HOUR)[0].undo.state, "available");
  const first = undoAction(store, "a", "owner", T0 + HOUR);
  assert.equal(first.ok, true);
  assert.equal(first.plan.strategy, "restore-previous");
  assert.equal(listActions(store, T0 + HOUR)[0].undo.state, "undone");
  assert.deepEqual(undoAction(store, "a", "owner", T0 + HOUR), {
    ok: false,
    reason: "Already undone",
  });
});

test("undo is refused after the window and for actions with nothing to undo", () => {
  const store = fakeStore();
  recordDecision(store, "s1", decide(make({ id: "a" })));
  recordDecision(store, "s1", decide(make({ id: "r", op: "task.get" })));
  assert.equal(
    listActions(store, T0 + 25 * HOUR).find((i) => i.actionId === "a").undo
      .state,
    "expired",
  );
  assert.equal(undoAction(store, "a", "owner", T0 + 25 * HOUR).ok, false);
  assert.deepEqual(undoAction(store, "r", "owner", T0), {
    ok: false,
    reason: "This action has nothing to undo",
  });
  assert.deepEqual(undoAction(store, "missing", "owner", T0), {
    ok: false,
    reason: "No such action",
  });
});

test("a malformed event is skipped, not thrown", () => {
  const store = fakeStore();
  store.appendEvent("s1", "decision_queued", "not json");
  store.appendEvent("s1", "decision_auto", "{}");
  assert.deepEqual(listQueue(store), []);
  assert.deepEqual(listActions(store, T0), []);
});
