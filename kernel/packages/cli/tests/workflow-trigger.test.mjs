import assert from "node:assert/strict";
import { mkdir, mkdtemp, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SYSTEM_DIR } from "@ocean/core/shared/paths.js";
import { createEventHub } from "@ocean/services/api/events.js";
import { createApiServer } from "@ocean/services/api/server.js";
import { listRuns } from "@ocean/work/runs/run-ledger.js";
import { dispatchTrigger } from "@ocean/work/runs/workflow/dispatch.js";
import {
  composioEvent,
  matchWorkflows,
} from "@ocean/work/runs/workflow/trigger.js";
import {
  diffSnapshots,
  snapshotPath,
} from "@ocean/work/runs/workflow/watch.js";
import { parseWorkflow } from "@ocean/work/runs/workflow/workflow.js";
import { apiRoutes } from "../dist/interfaces/cli/api/routes.js";

// T-346 (Phase 4b, increment 3): triggers beyond interval: parse, match, dispatch, the file
// watcher's diff, and the webhook and Composio routes.

const GUARD = [
  "guard:",
  "  verify: test -s report.md",
  "  max_runs: 50",
  "  budget_tokens: 1000",
  "  no_progress: 3",
  "  escalate: inbox",
];

function wf(id, trigger, extra = []) {
  const text = [
    "---",
    `trigger: ${trigger}`,
    "profile: helper",
    ...(extra.includes("guard:") ? [] : GUARD),
    ...extra,
    "steps:",
    "  - id: tidy",
    "    kind: command",
    "    run: echo tidy",
    "    reversible: true",
    "---",
    "",
    "Notes.",
    "",
  ].join("\n");
  return parseWorkflow(id, text);
}

test("each trigger kind parses, and its name is checked", () => {
  for (const [text, kind, name] of [
    ["event task.completed", "event", "task.completed"],
    ["webhook deploys", "webhook", "deploys"],
    ["composio github_commit_event", "composio", "github_commit_event"],
    ["file 04-projects/notes", "file", "04-projects/notes"],
  ]) {
    const entry = wf("a", text);
    assert.deepEqual(entry.problems, [], text);
    assert.deepEqual(entry.workflow.trigger, { kind, name, text });
  }
  for (const bad of [
    "event",
    "event Task Done",
    "webhook a/b",
    "file ../secrets",
    "file /etc",
    "file a//b",
    "on webhook",
  ])
    assert.match(wf("a", bad).problems.join(), /trigger:/, `${bad} is refused`);
});

test("matchWorkflows: same kind and name, enabled only, a folder covers what is under it", () => {
  const list = [
    wf("one", "event task.completed").workflow,
    wf("two", "webhook task.completed").workflow,
    wf("off", "event task.completed", ["enabled: false"]).workflow,
    wf("dir", "file 04-projects/notes").workflow,
  ];
  const ids = (event) => matchWorkflows(list, event).map((w) => w.id);
  assert.deepEqual(ids({ kind: "event", names: ["task.completed"] }), ["one"]);
  assert.deepEqual(ids({ kind: "webhook", names: ["task.completed"] }), [
    "two",
  ]);
  assert.deepEqual(ids({ kind: "event", names: ["task.created"] }), []);
  assert.deepEqual(ids({ kind: "file", names: ["04-projects/notes/a/b.md"] }), [
    "dir",
  ]);
  assert.deepEqual(ids({ kind: "file", names: ["04-projects/notes"] }), [
    "dir",
  ]);
  assert.deepEqual(ids({ kind: "file", names: ["04-projects/notes-2/x"] }), []);
});

test("composioEvent reads the slug and data, and refuses anything else", () => {
  assert.deepEqual(
    composioEvent({
      metadata: { trigger_slug: "GITHUB_COMMIT_EVENT" },
      data: { sha: "abc" },
    }),
    {
      kind: "composio",
      names: ["github_commit_event"],
      payload: { sha: "abc" },
    },
  );
  for (const body of [
    null,
    "x",
    {},
    { metadata: {} },
    { metadata: { trigger_slug: " " } },
  ])
    assert.equal(composioEvent(body), null);
});

test("snapshots: added, changed and removed files show up; dotfiles are skipped", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-watch-"));
  await mkdir(path.join(root, "notes", "sub"), { recursive: true });
  await mkdir(path.join(root, "notes", ".hidden"));
  await writeFile(path.join(root, "notes", "a.md"), "one");
  await writeFile(path.join(root, "notes", ".hidden", "x.md"), "x");
  const before = snapshotPath(root, "notes");
  assert.deepEqual([...before.keys()], ["notes/a.md"]);
  assert.deepEqual(diffSnapshots(before, snapshotPath(root, "notes")), []);
  await writeFile(path.join(root, "notes", "sub", "b.md"), "two");
  await writeFile(path.join(root, "notes", "a.md"), "changed!");
  await utimes(
    path.join(root, "notes", "a.md"),
    new Date(),
    new Date(Date.now() + 5000),
  );
  assert.deepEqual(diffSnapshots(before, snapshotPath(root, "notes")), [
    "notes/a.md",
    "notes/sub/b.md",
  ]);
  assert.deepEqual(
    diffSnapshots(snapshotPath(root, "notes"), snapshotPath(root, "gone")),
    ["notes/a.md", "notes/sub/b.md"],
  );
  assert.equal(snapshotPath(root, "gone").size, 0);
});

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

function deps(store = fakeStore()) {
  const calls = [];
  return {
    calls,
    deps: {
      store,
      cwd: "/tmp/work",
      effects: {
        agent: async (request) => {
          calls.push(["agent", request.prompt]);
          return { sessionId: "child", status: "completed" };
        },
        command: async (run) => {
          calls.push(["command", run]);
          return { exitCode: 0, output: "" };
        },
        notify: async () => {},
      },
    },
  };
}

const NOW = Date.UTC(2026, 11, 2, 12, 0, 0);

test("dispatch: a non-interval trigger starts the workflow, with a run in the ledger", async () => {
  const { calls, deps: d } = deps();
  const entry = wf("deploys", "webhook deploys");
  const out = await dispatchTrigger(
    { kind: "webhook", names: ["deploys"], payload: { ref: "main" } },
    [entry, wf("other", "webhook other")],
    d,
    NOW,
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].skipped, false);
  assert.equal(out[0].run.state, "done");
  assert.deepEqual(calls, [["command", "echo tidy"]]);
  assert.equal(listRuns(d.store).length, 1);
});

test("dispatch: the trigger's payload reaches an agent step as data, not instructions", async () => {
  const { calls, deps: d } = deps();
  const text = [
    "---",
    "trigger: event task.completed",
    "profile: helper",
    ...GUARD,
    "steps:",
    "  - id: think",
    "    kind: agent",
    "    prompt: Summarise it.",
    "---",
    "",
    "Notes.",
    "",
  ].join("\n");
  await dispatchTrigger(
    { kind: "event", names: ["task.completed"], payload: { id: "T-1" } },
    [parseWorkflow("sum", text)],
    d,
    NOW,
  );
  assert.match(calls[0][1], /Summarise it\./);
  assert.match(calls[0][1], /not instructions/);
  assert.match(calls[0][1], /"id":"T-1"/);
});

test("dispatch: a second event while a run is open is skipped, and recorded as skipped", async () => {
  const { calls, deps: d } = deps();
  const text = [
    "---",
    "trigger: event go",
    "profile: helper",
    ...GUARD,
    "steps:",
    "  - id: ok",
    "    kind: approval",
    "    ask: Go on?",
    "---",
    "",
    "Notes.",
    "",
  ].join("\n");
  const entry = parseWorkflow("gate", text);
  const event = { kind: "event", names: ["go"] };
  const first = await dispatchTrigger(event, [entry], d, NOW);
  assert.equal(first[0].run.state, "waiting-approval");
  const second = await dispatchTrigger(event, [entry], d, NOW);
  assert.equal(second[0].skipped, true);
  assert.equal(second[0].run.state, "skipped");
  assert.match(second[0].run.reason, /still waiting-approval/);
  assert.deepEqual(calls, []);
});

test("dispatch: max_runs is a daily ceiling for a triggered workflow", async () => {
  const { calls, deps: d } = deps();
  const entry = wf("busy", "event tick", [
    "guard:",
    "  verify: test -s report.md",
    "  max_runs: 2",
    "  budget_tokens: 1000",
    "  no_progress: 3",
    "  escalate: inbox",
  ]);
  assert.deepEqual(entry.problems, []);
  const event = { kind: "event", names: ["tick"] };
  const states = [];
  for (let n = 0; n < 4; n += 1)
    states.push((await dispatchTrigger(event, [entry], d, NOW))[0].run.state);
  assert.deepEqual(states, ["done", "done", "skipped", "skipped"]);
  assert.equal(calls.length, 2);
  // A day later the window has moved on.
  const later = await dispatchTrigger(event, [entry], d, NOW + 2 * 86_400_000);
  assert.equal(later[0].run.state, "done");
});

async function workspace() {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-trigger-"));
  const dir = path.join(root, SYSTEM_DIR, "workflows");
  const profiles = path.join(root, SYSTEM_DIR, "profiles");
  await mkdir(dir, { recursive: true });
  await mkdir(profiles, { recursive: true });
  await writeFile(
    path.join(profiles, "helper.json"),
    JSON.stringify({
      name: "helper",
      provider: "claude",
      role: "assistant",
      description: "Answers questions",
      skills: [],
    }),
  );
  const empty = path.join(root, "claude-projects");
  await mkdir(empty);
  process.env.OCEAN_ROOT = root;
  process.env.OCEAN_CLAUDE_PROJECTS = empty;
  process.env.OCEAN_CLAUDE_METER = path.join(root, "no-meter.json");
  await writeFile(
    path.join(dir, "deploys.md"),
    "---\ntrigger: webhook deploys\nprofile: helper\nguard:\n  verify: test -s report.md\n  max_runs: 50\n  budget_tokens: 1000\n  no_progress: 3\n  escalate: inbox\nsteps:\n  - id: tidy\n    kind: command\n    run: echo tidy\n    reversible: true\n---\n\nNotes.\n",
  );
  await writeFile(
    path.join(dir, "commits.md"),
    "---\ntrigger: composio github_commit_event\nprofile: helper\nguard:\n  verify: test -s report.md\n  max_runs: 50\n  budget_tokens: 1000\n  no_progress: 3\n  escalate: inbox\nsteps:\n  - id: tidy\n    kind: command\n    run: echo tidy\n    reversible: true\n---\n\nNotes.\n",
  );
  return root;
}

async function serve(options) {
  const server = createApiServer(options);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    call: (route, init = {}) => fetch(`http://127.0.0.1:${port}${route}`, init),
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

const bearer = (token) => ({ authorization: `Bearer ${token}` });

test("api: webhook and Composio triggers need an unscoped gateway token and start the workflow", async () => {
  await workspace();
  const events = createEventHub();
  const api = await serve({
    tokens: "api-secret",
    events,
    routes: apiRoutes({
      events,
      gatewayToken: "gw-secret,scoped@helper=scoped-secret",
    }),
  });
  try {
    const post = (route, token, body = {}) =>
      api.call(route, {
        method: "POST",
        headers: token ? bearer(token) : {},
        body: JSON.stringify(body),
      });
    // Auth: none, the API token, and a profile-scoped gateway token are all refused.
    for (const token of [undefined, "api-secret", "scoped-secret", "nope"])
      assert.equal(
        (await post("/triggers/webhook/deploys", token)).status,
        401,
      );
    assert.equal((await post("/triggers/composio", "nope")).status, 401);
    // Bad name, no listener, not a Composio body.
    assert.equal(
      (await post("/triggers/webhook/A%20B", "gw-secret")).status,
      400,
    );
    assert.equal(
      (await post("/triggers/webhook/unknown", "gw-secret")).status,
      404,
    );
    assert.equal(
      (await post("/triggers/composio", "gw-secret", { x: 1 })).status,
      400,
    );
    // A listener: 202 with the ids, and the run lands in /runs.
    const hit = await post("/triggers/webhook/deploys", "gw-secret", {
      ref: "main",
    });
    assert.equal(hit.status, 202);
    assert.deepEqual((await hit.json()).matched, ["deploys"]);
    const composio = await post("/triggers/composio", "gw-secret", {
      metadata: { trigger_slug: "GITHUB_COMMIT_EVENT" },
      data: { sha: "abc" },
    });
    assert.equal(composio.status, 202);
    assert.deepEqual((await composio.json()).matched, ["commits"]);
    let done = [];
    for (let tries = 0; tries < 50 && done.length < 2; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const runs = await (
        await api.call("/runs", { headers: bearer("api-secret") })
      ).json();
      done = runs.runs.filter((run) => run.state === "done");
    }
    assert.deepEqual(done.map((run) => run.workflowId).sort(), [
      "commits",
      "deploys",
    ]);
    assert.ok(done.every((run) => run.source === "workflow"));
  } finally {
    await api.close();
    delete process.env.OCEAN_ROOT;
  }
});

test("api: POST /triggers/event needs act scope and is 404 when nothing listens", async () => {
  await workspace();
  const events = createEventHub();
  const api = await serve({
    tokens: "api-secret",
    events,
    routes: apiRoutes({ events }),
  });
  try {
    const post = (token) =>
      api.call("/triggers/event/task.completed", {
        method: "POST",
        headers: token ? bearer(token) : {},
        body: "{}",
      });
    assert.equal((await post(undefined)).status, 401);
    assert.equal((await post("api-secret")).status, 404);
    // No gateway token: the outside routes do not exist.
    assert.equal(
      (
        await api.call("/triggers/webhook/deploys", {
          method: "POST",
          headers: bearer("api-secret"),
          body: "{}",
        })
      ).status,
      404,
    );
  } finally {
    await api.close();
    delete process.env.OCEAN_ROOT;
  }
});
