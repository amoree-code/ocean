import assert from "node:assert/strict";
import test from "node:test";
import { listRuns } from "@ocean/work/runs/run-ledger.js";
import { dispatchRetries } from "@ocean/work/runs/workflow/dispatch.js";
import { executeWorkflow } from "@ocean/work/runs/workflow/execute.js";
import {
  backoffMs,
  dueRetries,
  failureSignature,
  handleFailure,
} from "@ocean/work/runs/workflow/failure.js";
import { parseWorkflow } from "@ocean/work/runs/workflow/workflow.js";

// T-346 (Phase 4b, increment 6): what happens after a run fails. Effects are fakes; what is
// checked is the decision (stop, retry, escalate) and what is recorded.

function fakeStore() {
  const events = [];
  const sessions = new Map();
  return {
    get: (id) => sessions.get(id) ?? null,
    create(input) {
      sessions.set(input.sessionId, input);
      return input;
    },
    appendEvent(sessionId, type, data) {
      events.push({
        eventId: events.length + 1,
        sessionId,
        type,
        data,
        createdAt: new Date(
          Date.UTC(2026, 11, 2, 10, 0, events.length),
        ).toISOString(),
      });
    },
    listEventsByType: (types) => events.filter((e) => types.includes(e.type)),
    events,
  };
}

function workflow(extra = []) {
  const text = [
    "---",
    "trigger: manual",
    "profile: helper",
    ...extra,
    "steps:",
    "  - id: build",
    "    kind: command",
    "    run: make build",
    "    reversible: true",
    "---",
    "",
    "Notes.",
    "",
  ].join("\n");
  const entry = parseWorkflow("demo", text);
  assert.deepEqual(entry.problems, []);
  return entry.workflow;
}

// `outputs` is the queue of command results; each call takes the next one.
function harness(outputs) {
  const store = fakeStore();
  const escalations = [];
  const records = [];
  const queue = [...outputs];
  const deps = {
    store,
    cwd: "/tmp/work",
    effects: {
      agent: async () => ({ sessionId: "child", status: "completed" }),
      command: async () => {
        const next = queue.shift() ?? { exitCode: 0, output: "" };
        return next;
      },
      notify: async () => {},
      escalate: async (input) => {
        escalations.push(input);
      },
      openFailureRecord: async (input) => {
        records.push(input);
      },
    },
  };
  return { store, deps, escalations, records };
}

const FAIL = (output) => ({ exitCode: 1, output });

test("failureSignature ignores numbers, ids and hashes but not the cause", () => {
  const a = failureSignature(
    "demo",
    "build: command exited 3: pid 4821 at 14:02",
  );
  const b = failureSignature(
    "demo",
    "build: command exited 9: pid 77 at 09:11",
  );
  const c = failureSignature("demo", "build: command exited 3: disk full");
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.notEqual(
    a,
    failureSignature("other", "build: command exited 3: pid 4821 at 14:02"),
  );
  assert.match(a, /^workflow\/StepFailed\/[0-9a-f]{8}$/);
});

test("backoff grows by four and stops at an hour", () => {
  assert.equal(backoffMs(0), 30_000);
  assert.equal(backoffMs(1), 120_000);
  assert.equal(backoffMs(2), 480_000);
  assert.equal(backoffMs(9), 3_600_000);
});

test("on_fail: stop leaves the failed run alone", async () => {
  const { store, deps, escalations, records } = harness([FAIL("boom")]);
  const run = await executeWorkflow(workflow(["on_fail: stop"]), deps);
  assert.equal(run.state, "failed");
  assert.equal(escalations.length, 0);
  assert.equal(records.length, 0);
  assert.equal(store.listEventsByType(["workflow_retry"]).length, 0);
  const outcome = JSON.parse(
    store.listEventsByType(["workflow_failure"])[0].data,
  );
  assert.equal(outcome.action, "stopped");
});

test("on_fail: escalate (the default) leaves a note and opens a failure record", async () => {
  const { store, deps, escalations, records } = harness([FAIL("boom")]);
  const run = await executeWorkflow(workflow(), deps);
  assert.equal(run.state, "failed");
  assert.equal(escalations.length, 1);
  assert.equal(escalations[0].cause, "failed");
  assert.equal(escalations[0].runId, run.runId);
  assert.equal(escalations[0].workflowId, "demo");
  assert.equal(records.length, 1);
  assert.equal(records[0].signature, escalations[0].signature);
  assert.match(records[0].title, /demo/);
  assert.equal(store.listEventsByType(["workflow_retry"]).length, 0);
});

test("on_fail: retry schedules a retry with backoff instead of escalating", async () => {
  const { store, deps, escalations } = harness([FAIL("boom")]);
  const flow = workflow(["on_fail: retry", "retries: 2"]);
  const run = await executeWorkflow(flow, deps);
  assert.equal(run.state, "failed");
  assert.equal(escalations.length, 0);
  const [event] = store.listEventsByType(["workflow_retry"]);
  const data = JSON.parse(event.data);
  assert.equal(data.runId, run.runId);
  assert.equal(data.attempt, 1);
  assert.ok(data.dueAt > Date.now() + 20_000);
});

test("a retry is not due before its time, is due after, and starts once", async () => {
  const { store, deps } = harness([FAIL("boom"), { exitCode: 0, output: "" }]);
  const flow = workflow(["on_fail: retry", "retries: 2"]);
  const failed = await executeWorkflow(flow, deps);
  const entries = [{ id: "demo", workflow: flow, problems: [] }];
  const dueAt = JSON.parse(
    store.listEventsByType(["workflow_retry"])[0].data,
  ).dueAt;

  assert.deepEqual(dueRetries(store, dueAt - 1), []);
  assert.equal((await dispatchRetries(entries, deps, dueAt - 1)).length, 0);

  assert.deepEqual(dueRetries(store, dueAt), [
    { workflowId: "demo", runId: failed.runId },
  ]);
  const started = await dispatchRetries(entries, deps, dueAt);
  assert.equal(started.length, 1);
  assert.equal(started[0].state, "done");
  assert.equal(started[0].retryOf, failed.runId);

  // The retry exists now, so the same event is not started a second time.
  assert.deepEqual(dueRetries(store, dueAt + 60_000), []);
  assert.equal(
    (await dispatchRetries(entries, deps, dueAt + 60_000)).length,
    0,
  );
});

test("a retry of a workflow that was switched off is not started", async () => {
  const { store, deps } = harness([FAIL("boom")]);
  const flow = workflow(["on_fail: retry"]);
  await executeWorkflow(flow, deps);
  const dueAt = JSON.parse(
    store.listEventsByType(["workflow_retry"])[0].data,
  ).dueAt;
  const off = { ...flow, enabled: false };
  assert.equal(
    (
      await dispatchRetries(
        [{ id: "demo", workflow: off, problems: [] }],
        deps,
        dueAt,
      )
    ).length,
    0,
  );
  assert.equal(
    (await dispatchRetries([], deps, dueAt)).length,
    0,
    "a deleted workflow is skipped too",
  );
  assert.equal(listRuns(store).length, 1);
});

test("the same failure twice stops and asks instead of retrying again", async () => {
  const { store, deps, escalations, records } = harness([
    FAIL("boom"),
    FAIL("boom"),
  ]);
  const flow = workflow(["on_fail: retry", "retries: 5"]);
  const entries = [{ id: "demo", workflow: flow, problems: [] }];
  await executeWorkflow(flow, deps);
  const dueAt = JSON.parse(
    store.listEventsByType(["workflow_retry"])[0].data,
  ).dueAt;
  const [second] = await dispatchRetries(entries, deps, dueAt);
  assert.equal(second.state, "failed");
  assert.equal(escalations.length, 1);
  assert.equal(escalations[0].cause, "repeated");
  assert.equal(escalations[0].attempts, 2);
  assert.equal(records.length, 1);
  assert.equal(
    store.listEventsByType(["workflow_retry"]).length,
    1,
    "no third try",
  );
});

test("different failures use up the retries, then escalate", async () => {
  const { store, deps, escalations } = harness([
    FAIL("first problem"),
    FAIL("second problem"),
    FAIL("third problem"),
  ]);
  const flow = workflow(["on_fail: retry", "retries: 2"]);
  const entries = [{ id: "demo", workflow: flow, problems: [] }];
  await executeWorkflow(flow, deps);
  let at = JSON.parse(store.listEventsByType(["workflow_retry"])[0].data).dueAt;
  await dispatchRetries(entries, deps, at);
  const events = store.listEventsByType(["workflow_retry"]);
  assert.equal(events.length, 2);
  assert.equal(JSON.parse(events[1].data).attempt, 2);
  assert.equal(escalations.length, 0);
  at = JSON.parse(events[1].data).dueAt;
  const [last] = await dispatchRetries(entries, deps, at);
  assert.equal(last.state, "failed");
  assert.equal(escalations.length, 1);
  assert.equal(escalations[0].cause, "retries-exhausted");
  assert.equal(escalations[0].attempts, 3);
  assert.equal(store.listEventsByType(["workflow_retry"]).length, 2);
});

test("a failing effect never hides the failure", async () => {
  const { store, deps } = harness([FAIL("boom")]);
  deps.effects.escalate = async () => {
    throw new Error("disk full");
  };
  const run = await executeWorkflow(workflow(), deps);
  assert.equal(run.state, "failed");
  assert.equal(listRuns(store)[0].state, "failed");
});

test("a failure record that already exists does not break the escalation", async () => {
  const { deps, escalations } = harness([FAIL("boom")]);
  deps.effects.openFailureRecord = async () => {
    throw new Error("signature already has a record");
  };
  const run = await executeWorkflow(workflow(), deps);
  assert.equal(run.state, "failed");
  assert.equal(escalations.length, 1);
});

test("handleFailure can be called with no effects wired", async () => {
  const { store, deps } = harness([FAIL("boom")]);
  const flow = workflow();
  const run = await executeWorkflow(flow, {
    ...deps,
    effects: {
      ...deps.effects,
      escalate: undefined,
      openFailureRecord: undefined,
    },
  });
  const action = await handleFailure(flow, run, { store, effects: {} });
  assert.equal(action, "escalated");
});
