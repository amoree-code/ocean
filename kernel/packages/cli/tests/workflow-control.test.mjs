import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createEventHub } from "@ocean/services/api/events.js";
import { createApiServer } from "@ocean/services/api/server.js";
import { currentRun, listRuns } from "@ocean/work/runs/run-ledger.js";
import { dispatchDue } from "@ocean/work/runs/workflow/dispatch.js";
import {
  cancelRun,
  executeWorkflow,
  retryWorkflowRun,
} from "@ocean/work/runs/workflow/execute.js";
import { dueIntervals } from "@ocean/work/runs/workflow/trigger.js";
import {
  parseWorkflow,
  setWorkflowEnabled,
  withEnabled,
} from "@ocean/work/runs/workflow/workflow.js";
import { apiRoutes } from "../dist/interfaces/cli/api/routes.js";

// T-346 (Phase 4b, increment 2 slice 3): cancel and retry (core and API), enable and disable
// (the file's `enabled:` line), and the interval trigger.

const GUARD = [
  "guard:",
  "  verify: test -s report.md",
  "  max_runs: 50",
  "  budget_tokens: 1000",
  "  no_progress: 3",
  "  escalate: inbox",
];

function wf(id, trigger, steps, extra = []) {
  const entry = parseWorkflow(
    id,
    [
      "---",
      `trigger: ${trigger}`,
      "profile: helper",
      ...(trigger === "manual" ? [] : GUARD),
      ...extra,
      "steps:",
      ...steps,
      "---",
      "",
      "Notes.",
      "",
    ].join("\n"),
  );
  assert.deepEqual(entry.problems, []);
  return entry;
}

const SAFE = [
  "  - id: tidy",
  "    kind: command",
  "    run: echo tidy",
  "    reversible: true",
];
const ASK = ["  - id: ok", "    kind: approval", "    ask: Go?"];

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
  };
}

function deps(over = {}) {
  const calls = [];
  return {
    calls,
    deps: {
      store: fakeStore(),
      cwd: "/tmp/work",
      effects: {
        agent: async (request) => {
          calls.push(["agent", request.prompt]);
          return { sessionId: "child", status: "completed" };
        },
        command: async (run) => {
          calls.push(["command", run]);
          return over.command?.(run) ?? { exitCode: 0, output: "" };
        },
        notify: async () => {},
      },
    },
  };
}

const T0 = Date.UTC(2026, 11, 2, 10, 0, 0);
const HOUR = 3_600_000;

test("withEnabled changes only the enabled line, or adds it after trigger", () => {
  const file =
    "---\ntrigger: manual\nprofile: p\nenabled: true\nsteps:\n  - id: a\n---\n\nBody\n";
  assert.equal(
    withEnabled(file, false),
    "---\ntrigger: manual\nprofile: p\nenabled: false\nsteps:\n  - id: a\n---\n\nBody\n",
  );
  assert.equal(
    withEnabled("---\ntrigger: manual\nprofile: p\n---\n", false),
    "---\ntrigger: manual\nenabled: false\nprofile: p\n---\n",
  );
  assert.equal(withEnabled("no frontmatter", true), null);
  // An `enabled:` in the body or a step is not the workflow's own.
  assert.equal(
    withEnabled("---\ntrigger: manual\n---\nenabled: true\n", false)?.endsWith(
      "---\nenabled: true\n",
    ),
    true,
  );
});

test("dueIntervals: the clock runs from the last run (a skipped one counts) or from arming", () => {
  const every = wf("tick", "every 1h", SAFE).workflow;
  const off = wf("off", "every 1h", SAFE, ["enabled: false"]).workflow;
  const manual = wf("hand", "manual", SAFE).workflow;
  const ids = (runs, armedAt, now) =>
    dueIntervals([every, off, manual], runs, armedAt, now).map((w) => w.id);
  assert.deepEqual(ids([], T0, T0 + HOUR - 1), [], "not up yet");
  assert.deepEqual(ids([], T0, T0 + HOUR), ["tick"], "never ran: from arming");
  const ran = (state) => ({
    workflowId: "tick",
    state,
    startedAt: new Date(T0 + HOUR).toISOString(),
  });
  assert.deepEqual(ids([ran("done")], T0, T0 + HOUR + 10), []);
  assert.deepEqual(ids([ran("skipped")], T0, T0 + HOUR + 10), []);
  assert.deepEqual(ids([ran("done")], T0, T0 + 2 * HOUR), ["tick"]);
});

test("dispatchDue: starts a due workflow once, then waits a full interval", async () => {
  const { calls, deps: d } = deps();
  const list = [wf("tick", "every 1h", SAFE)];
  // The fake store stamps its first event at T0, so the service "came up" an hour before.
  const armed = T0 - HOUR;
  assert.deepEqual(await dispatchDue(list, d, armed, armed + 1000), []);
  const first = await dispatchDue(list, d, armed, T0);
  assert.equal(first.length, 1);
  assert.equal(first[0].run.state, "done");
  assert.deepEqual(calls, [["command", "echo tidy"]]);
  assert.deepEqual(await dispatchDue(list, d, armed, T0 + 500), []);
  assert.equal(listRuns(d.store).length, 1);
  assert.equal((await dispatchDue(list, d, armed, T0 + HOUR)).length, 1);
});

test("dispatchDue: a run that is still open skips the next one, and the skip is recorded", async () => {
  const { deps: d } = deps();
  const list = [wf("tick", "every 1h", [...ASK])];
  const first = await dispatchDue(list, d, T0, T0 + HOUR);
  assert.equal(first[0].run.state, "waiting-approval");
  const second = await dispatchDue(list, d, T0, T0 + 3 * HOUR);
  assert.equal(second.length, 1);
  assert.equal(second[0].skipped, true);
  assert.equal(second[0].run.state, "skipped");
  assert.match(second[0].run.reason, /still waiting-approval/);
});

test("cancelRun stops a waiting run, and refuses a finished or unknown one", async () => {
  const { deps: d } = deps();
  const waiting = await executeWorkflow(
    wf("a", "manual", [...ASK]).workflow,
    d,
  );
  assert.equal(waiting.state, "waiting-approval");
  const cancelled = cancelRun(d.store, waiting.runId);
  assert.equal(cancelled.state, "cancelled");
  assert.throws(() => cancelRun(d.store, waiting.runId), /already cancelled/);
  const done = await executeWorkflow(wf("b", "manual", SAFE).workflow, d);
  assert.throws(() => cancelRun(d.store, done.runId), /already done/);
  assert.throws(() => cancelRun(d.store, "nope"), /No such run/);
});

test("retryWorkflowRun: a failed run starts again with the same trigger data; others are refused", async () => {
  let fail = true;
  const { calls, deps: d } = deps({
    command: () => ({ exitCode: fail ? 1 : 0, output: "boom" }),
  });
  const flow = wf("again", "manual", [
    "  - id: think",
    "    kind: agent",
    "    prompt: Look.",
    "  - id: tidy",
    "    kind: command",
    "    run: echo tidy",
    "    reversible: true",
  ]).workflow;
  const first = await executeWorkflow(flow, d, { context: { ref: "main" } });
  assert.equal(first.state, "failed");
  fail = false;
  const second = await retryWorkflowRun(flow, first.runId, d);
  assert.equal(second.state, "done");
  assert.equal(second.retryOf, first.runId);
  const prompts = calls.filter((c) => c[0] === "agent").map((c) => c[1]);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /"ref":"main"/);
  await assert.rejects(
    retryWorkflowRun(flow, second.runId, d),
    /only a failed or cancelled run/,
  );
  await assert.rejects(retryWorkflowRun(flow, "nope", d), /No run nope/);
});

test("retryWorkflowRun is refused while another run of the workflow is open", async () => {
  const { deps: d } = deps();
  const flow = wf("busy", "manual", [...ASK]).workflow;
  const open = await executeWorkflow(flow, d);
  const old = await executeWorkflow(flow, d);
  cancelRun(d.store, old.runId);
  await assert.rejects(
    retryWorkflowRun(flow, old.runId, d),
    /still waiting-approval/,
  );
  assert.equal(currentRun(d.store, open.runId).state, "waiting-approval");
});

// The CLI and the API, end to end, against a throwaway Ocean root.
const MAIN = fileURLToPath(new URL("../dist/main.js", import.meta.url));

function workspace() {
  const root = mkdtempSync(path.join(tmpdir(), "wf-control-"));
  const dir = path.join(root, "bridge", "workflows");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, "flaky.md"),
    "---\ntrigger: manual\nprofile: helper\nsteps:\n  - id: boom\n    kind: command\n    run: exit 3\n    reversible: true\n---\n",
  );
  writeFileSync(
    path.join(dir, "gate.md"),
    "---\ntrigger: manual\nprofile: helper\nsteps:\n  - id: ok\n    kind: approval\n    ask: Go?\n---\n",
  );
  return { root, dir };
}

function cli(root, ...args) {
  return spawnSync(process.execPath, [MAIN, "workflows", ...args], {
    env: { ...process.env, OCEAN_ROOT: root },
    encoding: "utf8",
  });
}

test("ocean workflows enable|disable edits the file's enabled flag and nothing else", async () => {
  const { root, dir } = workspace();
  const file = path.join(dir, "gate.md");
  const before = readFileSync(file, "utf8");
  const off = cli(root, "disable", "gate");
  assert.equal(off.status, 0, off.stderr);
  assert.deepEqual(JSON.parse(off.stdout), { id: "gate", enabled: false });
  assert.equal(
    readFileSync(file, "utf8"),
    before.replace("trigger: manual\n", "trigger: manual\nenabled: false\n"),
  );
  const list = JSON.parse(cli(root, "list").stdout);
  assert.equal(list.find((w) => w.id === "gate").enabled, false);
  assert.equal(cli(root, "enable", "gate").status, 0);
  assert.equal(
    readFileSync(file, "utf8"),
    before.replace("trigger: manual\n", "trigger: manual\nenabled: true\n"),
  );
  assert.equal(cli(root, "enable", "nope").status, 1);
  assert.equal(await setWorkflowEnabled("Bad Id", true, dir), false);
});

test("ocean workflows retry and cancel work on a real run", () => {
  const { root } = workspace();
  const failed = cli(root, "run", "flaky");
  assert.equal(failed.status, 1);
  const first = JSON.parse(failed.stdout);
  assert.equal(first.state, "failed");
  const again = cli(root, "retry", "flaky", first.runId);
  const second = JSON.parse(again.stdout);
  assert.equal(second.state, "failed");
  assert.equal(second.retryOf, first.runId);
  const gate = JSON.parse(cli(root, "run", "gate").stdout);
  assert.equal(gate.state, "waiting-approval");
  const stopped = JSON.parse(cli(root, "cancel", gate.runId).stdout);
  assert.equal(stopped.state, "cancelled");
  assert.equal(cli(root, "cancel", gate.runId).status, 1);
});

test("api: POST /runs/:id/cancel and /retry need act scope and check the run", async () => {
  const { root } = workspace();
  const first = JSON.parse(cli(root, "run", "flaky").stdout);
  const gate = JSON.parse(cli(root, "run", "gate").stdout);
  process.env.OCEAN_ROOT = root;
  const events = createEventHub();
  const server = createApiServer({
    tokens: "api-secret",
    events,
    routes: apiRoutes({ events }),
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const post = (route, token = "api-secret") =>
    fetch(`http://127.0.0.1:${port}${route}`, {
      method: "POST",
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body: "{}",
    });
  try {
    assert.equal((await post(`/runs/${gate.runId}/cancel`, null)).status, 401);
    assert.equal((await post("/runs/nope/cancel")).status, 404);
    const cancelled = await post(`/runs/${gate.runId}/cancel`);
    assert.equal(cancelled.status, 200);
    assert.equal((await cancelled.json()).state, "cancelled");
    assert.equal((await post(`/runs/${gate.runId}/cancel`)).status, 409);

    assert.equal((await post("/runs/nope/retry")).status, 404);
    const hit = await post(`/runs/${first.runId}/retry`);
    assert.equal(hit.status, 202);
    assert.deepEqual(await hit.json(), { retrying: first.runId });
    let retried;
    for (let tries = 0; tries < 50 && !retried; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const runs = await (
        await fetch(`http://127.0.0.1:${port}/runs`, {
          headers: { authorization: "Bearer api-secret" },
        })
      ).json();
      retried = runs.runs.find((run) => run.retryOf === first.runId);
    }
    assert.ok(retried, "the retry shows up in /runs");
    // A cancelled run can be retried too.
    assert.equal((await post(`/runs/${gate.runId}/retry`)).status, 202);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    delete process.env.OCEAN_ROOT;
  }
});
