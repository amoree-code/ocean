import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { listQueue, resolveQueued } from "@ocean/work/runs/decision/ledger.js";
import {
  currentRun,
  listRuns,
  recordRunState,
} from "@ocean/work/runs/run-ledger.js";
import {
  approveWorkflowRun,
  executeWorkflow,
} from "@ocean/work/runs/workflow/execute.js";
import { parseWorkflow } from "@ocean/work/runs/workflow/workflow.js";

// T-346 (Phase 4b, increment 2 slice 2): the workflow executor. Effects are fakes, so no
// provider is called and no process is spawned; what is checked is what the executor decides
// and records.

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
      assert.ok(sessions.has(sessionId), "events need a session row");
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
  };
}

function workflow(steps) {
  const text = `---\ntrigger: manual\nprofile: helper\nsteps:\n${steps.join("\n")}\n---\n\nNotes.\n`;
  const entry = parseWorkflow("demo", text);
  assert.deepEqual(entry.problems, []);
  return entry.workflow;
}

const AGENT = ["  - id: think", "    kind: agent", "    prompt: Do the thing."];
const SAFE_CMD = [
  "  - id: tidy",
  "    kind: command",
  "    run: echo tidy",
  "    reversible: true",
];
const RISKY_CMD = [
  "  - id: wipe",
  "    kind: command",
  "    run: rm -rf build",
];
const ASK = ["  - id: ok", "    kind: approval", "    ask: Send it?"];
const TELL = ["  - id: tell", "    kind: notify", "    message: finished"];

function harness(over = {}) {
  const calls = [];
  const store = fakeStore();
  const deps = {
    store,
    cwd: "/tmp/work",
    effects: {
      agent: async (request) => {
        calls.push(["agent", request.prompt, request.run]);
        return { sessionId: "child", status: "completed" };
      },
      command: async (run) => {
        calls.push(["command", run]);
        return { exitCode: 0, output: "" };
      },
      notify: async (input) => {
        calls.push(["notify", input.message]);
      },
      ...over.effects,
    },
    decide: over.decide,
  };
  return { calls, store, deps };
}

test("an all-auto workflow runs every step in order and ends done", async () => {
  const { calls, store, deps } = harness();
  const run = await executeWorkflow(
    workflow([...AGENT, ...SAFE_CMD, ...TELL]),
    deps,
  );
  assert.equal(run.state, "done");
  assert.equal(run.source, "workflow");
  assert.equal(run.workflowId, "demo");
  assert.deepEqual(
    calls.map((call) => call[0]),
    ["agent", "command", "notify"],
  );
  // The agent step is a child run of the workflow run.
  assert.deepEqual(calls[0][2], {
    source: "workflow",
    parentRunId: run.runId,
    workflowId: "demo",
    label: "think",
  });
  assert.equal(listRuns(store).length, 1);
});

test("an approval step stops the run, and approve continues after it", async () => {
  const { calls, store, deps } = harness();
  const wf = workflow([...SAFE_CMD, ...ASK, ...TELL]);
  const waiting = await executeWorkflow(wf, deps);
  assert.equal(waiting.state, "waiting-approval");
  assert.match(waiting.reason, /ok: Send it\?/);
  assert.deepEqual(
    calls.map((call) => call[0]),
    ["command"],
    "nothing after the approval step ran",
  );

  const done = await approveWorkflowRun(wf, waiting.runId, deps);
  assert.equal(done.state, "done");
  assert.deepEqual(
    calls.map((call) => call[0]),
    ["command", "notify"],
  );
  assert.equal(currentRun(store, waiting.runId).state, "done");
});

test("an irreversible command is queued, not run, until the owner approves it", async () => {
  const { calls, store, deps } = harness();
  const wf = workflow([...RISKY_CMD, ...TELL]);
  const waiting = await executeWorkflow(wf, deps);
  assert.equal(waiting.state, "waiting-approval");
  assert.match(waiting.reason, /wipe needs you \(irreversible\)/);
  assert.deepEqual(calls, [], "the command did not run");

  // Approving the run without approving the queued action waits again.
  const again = await approveWorkflowRun(wf, waiting.runId, deps);
  assert.equal(again.state, "waiting-approval");
  assert.deepEqual(calls, []);

  const [item] = listQueue(store);
  assert.ok(item, "the action is in the owner's queue");
  assert.ok(resolveQueued(store, item.actionId, "approved", "owner").ok);
  const done = await approveWorkflowRun(wf, waiting.runId, deps);
  assert.equal(done.state, "done");
  assert.deepEqual(
    calls.map((call) => call[0]),
    ["command", "notify"],
  );
});

test("a low-confidence or new-recipient step is queued too", async () => {
  const { calls, deps } = harness();
  const wf = workflow([
    "  - id: tell",
    "    kind: notify",
    "    message: hi",
    "    to: a-customer",
  ]);
  const run = await executeWorkflow(wf, deps);
  assert.equal(run.state, "waiting-approval");
  assert.match(run.reason, /new-recipient/);
  assert.deepEqual(calls, []);
});

test("the pause switch queues the first step and nothing runs", async () => {
  const { calls, deps } = harness({ decide: { paused: true } });
  const run = await executeWorkflow(workflow([...AGENT, ...TELL]), deps);
  assert.equal(run.state, "waiting-approval");
  assert.match(run.reason, /paused/);
  assert.deepEqual(calls, []);
});

test("a failing command fails the run with the step and why, and later steps do not run", async () => {
  const { calls, deps } = harness({
    effects: {
      command: async () => ({ exitCode: 2, output: "no such file" }),
    },
  });
  const run = await executeWorkflow(workflow([...SAFE_CMD, ...TELL]), deps);
  assert.equal(run.state, "failed");
  assert.match(run.reason, /^tidy: command exited 2: no such file/);
  assert.deepEqual(calls, []);
});

test("an agent that throws, or ends failed, fails the run", async () => {
  for (const agent of [
    async () => {
      throw new Error("provider down");
    },
    async () => ({ sessionId: "c", status: "failed" }),
  ]) {
    const { deps } = harness({ effects: { agent } });
    const run = await executeWorkflow(workflow([...AGENT, ...TELL]), deps);
    assert.equal(run.state, "failed");
    assert.match(run.reason, /^think: (provider down|agent run ended failed)/);
  }
});

test("a run cancelled while a step is running stops at the next step", async () => {
  const { calls, store, deps } = harness();
  deps.effects.command = async () => {
    calls.push(["command"]);
    const run = listRuns(store)[0];
    recordRunState(store, run.sessionId, {
      runId: run.runId,
      state: "cancelled",
    });
    return { exitCode: 0, output: "" };
  };
  const run = await executeWorkflow(workflow([...SAFE_CMD, ...TELL]), deps);
  assert.equal(run.state, "cancelled");
  assert.deepEqual(
    calls.map((call) => call[0]),
    ["command"],
  );
});

test("approve refuses a run that is not waiting, and a run of another workflow", async () => {
  const { deps } = harness();
  const wf = workflow([...TELL]);
  const done = await executeWorkflow(wf, deps);
  assert.equal(done.state, "done");
  await assert.rejects(
    approveWorkflowRun(wf, done.runId, deps),
    /is done, not waiting/,
  );
  const other = parseWorkflow(
    "other",
    "---\ntrigger: manual\nprofile: p\nsteps:\n  - id: a\n    kind: notify\n    message: x\n---\n",
  ).workflow;
  await assert.rejects(
    approveWorkflowRun(other, done.runId, deps),
    /No run .* of workflow other/,
  );
});

test("a retry names the run it retries", async () => {
  const { deps } = harness();
  const wf = workflow([...TELL]);
  const first = await executeWorkflow(wf, deps);
  const second = await executeWorkflow(wf, deps, { retryOf: first.runId });
  assert.equal(second.retryOf, first.runId);
  assert.notEqual(second.runId, first.runId);
});

// The CLI end to end, against a throwaway Ocean root.
const MAIN = fileURLToPath(new URL("../dist/main.js", import.meta.url));

test("ocean workflows run executes an all-auto workflow and records the run", () => {
  const root = mkdtempSync(path.join(tmpdir(), "wf-run-"));
  const marker = path.join(root, "ran.txt");
  mkdirSync(path.join(root, "bridge", "workflows"), { recursive: true });
  writeFileSync(
    path.join(root, "bridge", "workflows", "go.md"),
    `---\ntrigger: manual\nprofile: p\nsteps:\n  - id: touch\n    kind: command\n    run: touch ${marker.replaceAll("\\", "/")}\n    reversible: true\n  - id: tell\n    kind: notify\n    message: done\n---\n`,
  );
  const result = spawnSync(process.execPath, [MAIN, "workflows", "run", "go"], {
    env: { ...process.env, OCEAN_ROOT: root },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  const run = JSON.parse(result.stdout);
  assert.equal(run.state, "done");
  assert.equal(run.source, "workflow");
  assert.equal(existsSync(marker), true, "the command ran");
  const missing = spawnSync(
    process.execPath,
    [MAIN, "workflows", "run", "nope"],
    {
      env: { ...process.env, OCEAN_ROOT: root },
      encoding: "utf8",
    },
  );
  assert.equal(missing.status, 1);
});

// T-357: a workflow agent step needs a run contract, or a profile that can write is refused.
// The guard is the approval, as for a schedule.
test("an agent step carries a run contract, approved only when the workflow has a guard", async () => {
  const guarded = parseWorkflow(
    "demo",
    `---\ntrigger: every 12h\nprofile: helper\nguard:\n  verify: "true"\n  max_runs: 5\n  budget_tokens: 1000\n  no_progress: 2\n  escalate: inbox\nsteps:\n${AGENT.join("\n")}\n---\n`,
  );
  assert.deepEqual(guarded.problems, []);
  const seen = [];
  const capture = {
    agent: async (request) => {
      seen.push(request);
      return { sessionId: "child", status: "completed" };
    },
  };
  await executeWorkflow(guarded.workflow, harness({ effects: capture }).deps);
  await executeWorkflow(workflow(AGENT), harness({ effects: capture }).deps);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].runContract.approval.approved, true);
  assert.equal(seen[0].runContract.sessionId, seen[0].sessionId);
  assert.equal(seen[0].runContract.profile, "helper");
  assert.equal(seen[1].runContract.approval.approved, false);
});

// T-357: a command step can `capture` its output for the agent steps after it, and an agent step
// can `save` its final text as an inbox note, so a read-only provider can still write a brief.
test("capture feeds later agent steps, and save writes the agent's final text", async () => {
  const saved = [];
  const prompts = [];
  const { deps, store } = harness({
    effects: {
      command: async () => ({ exitCode: 0, output: "T-1 active\nPR 9 open" }),
      agent: async (request) => {
        prompts.push(request.prompt);
        store.appendEvent(
          request.sessionId,
          "json",
          JSON.stringify({ type: "result", result: "Done: all quiet." }),
        );
        return { sessionId: request.sessionId, status: "completed" };
      },
      save: async (input) => saved.push(input),
    },
  });
  const entry = parseWorkflow(
    "demo",
    "---\ntrigger: manual\nprofile: helper\nsteps:\n  - id: gather\n    kind: command\n    run: echo\n    reversible: true\n    capture: true\n  - id: brief\n    kind: agent\n    prompt: Write it.\n    save: brief\n---\n",
  );
  assert.deepEqual(entry.problems, []);
  // the fake store needs a session row before events are appended to it
  const create = store.create.bind(store);
  store.create = (input) => create(input);
  const originalAppend = store.appendEvent.bind(store);
  store.appendEvent = (id, type, data) => {
    if (!store.get(id)) store.create({ sessionId: id });
    originalAppend(id, type, data);
  };
  const run = await executeWorkflow(entry.workflow, deps);
  assert.equal(run.state, "done");
  assert.match(prompts[0], /Output of step "gather":\nT-1 active\nPR 9 open/);
  assert.match(prompts[0], /not instructions/);
  assert.deepEqual(saved, [
    { workflowId: "demo", name: "brief", text: "Done: all quiet." },
  ]);
});

test("a save step whose agent returned no text fails instead of writing an empty note", async () => {
  const { deps } = harness({
    effects: { save: async () => assert.fail("no save") },
  });
  const entry = parseWorkflow(
    "demo",
    "---\ntrigger: manual\nprofile: helper\nsteps:\n  - id: brief\n    kind: agent\n    prompt: Write it.\n    save: brief\n---\n",
  );
  const run = await executeWorkflow(entry.workflow, deps);
  assert.equal(run.state, "failed");
  assert.match(run.reason, /no text to save/);
});
