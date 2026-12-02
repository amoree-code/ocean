import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  oceanRoot,
  PROJECTS_DIR,
  SYSTEM_DIR,
} from "@ocean/core/shared/paths.js";
import { createEventHub } from "@ocean/services/api/events.js";
import { createApiServer } from "@ocean/services/api/server.js";
import { listQueue, resolveQueued } from "@ocean/work/runs/decision/ledger.js";
import {
  assertNotPaused,
  isPaused,
  OceanPausedError,
  pause,
  pauseState,
  resume,
} from "@ocean/work/runs/decision/pause.js";
import { routeAction } from "@ocean/work/runs/decision/route.js";
import { runAgent } from "@ocean/work/runs/run-agent.js";
import {
  listTaskLoops,
  runTaskLoopsOnce,
  startTaskLoop,
} from "@ocean/work/tasks/task-loop.js";
import {
  runDueSchedules,
  runSchedulerWorkerOnce,
  saveSchedule,
} from "../dist/application/scheduler/local-scheduler.js";
import { createAgentRuntime } from "../dist/composition/runtime.js";
import { apiRoutes } from "../dist/interfaces/cli/api/routes.js";

// T-345 (Phase 4, slice 5): the kill switch. One file; while it exists writes queue, an
// approval already given is not honoured, and no agent run, schedule or loop starts.

const T0 = Date.parse("2026-12-02T10:00:00Z");
const GUARD = {
  verify: "true",
  maxRuns: 100,
  budgetTokens: 1_000_000,
  noProgressRuns: 3,
  escalate: "inbox",
};

async function workspace() {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-pause-"));
  await mkdir(path.join(root, SYSTEM_DIR, "profiles"), { recursive: true });
  await writeFile(
    path.join(root, SYSTEM_DIR, "profiles", "helper.json"),
    JSON.stringify({
      name: "helper",
      provider: "claude",
      role: "assistant",
      skills: [],
    }),
  );
  process.env.OCEAN_ROOT = root;
  return root;
}

function fakeStore() {
  const events = [];
  const sessions = new Map();
  return {
    events,
    get: (id) => sessions.get(id) ?? null,
    create(input) {
      sessions.set(input.sessionId, input);
      return input;
    },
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
    listEventsByType: (types) => events.filter((e) => types.includes(e.type)),
  };
}

const input = (over = {}) => ({
  profile: "helper",
  op: "task.update",
  target: path.join(oceanRoot(), "04-projects", "T-1.md"),
  identifier: "T-1",
  projectId: null,
  confidence: "high",
  now: T0,
  ...over,
});

test("pause: one 0600 file, idempotent, resume removes it, an unreadable file still pauses", async () => {
  const root = await workspace();
  try {
    assert.equal(isPaused(), false);
    assert.deepEqual(pauseState(), {
      paused: false,
      since: null,
      by: null,
      reason: null,
    });
    const first = pause("owner", "demo", T0);
    assert.equal(first.paused, true);
    assert.equal(first.since, new Date(T0).toISOString());
    const file = path.join(root, SYSTEM_DIR, "state", "paused");
    if (process.platform !== "win32")
      assert.equal((await stat(file)).mode & 0o777, 0o600);
    // A second pause keeps the original owner, time and reason.
    assert.equal(pause("someone", "later", T0 + 5_000).by, "owner");
    assert.throws(() => assertNotPaused(), OceanPausedError);
    await writeFile(file, "not json");
    assert.equal(pauseState().paused, true, "fails closed");
    assert.equal(resume().paused, false);
    assert.equal(isPaused(), false);
    assert.doesNotThrow(() => assertNotPaused());
    assert.equal(resume().paused, false, "resume is idempotent");
  } finally {
    delete process.env.OCEAN_ROOT;
    await rm(root, { recursive: true, force: true });
  }
});

test("routeAction: paused queues even a high-confidence write and ignores an approved grant", async () => {
  const root = await workspace();
  try {
    const store = fakeStore();
    const money = input({ money: true });
    assert.equal(routeAction(store, "s", money).kind, "queued");
    const [item] = listQueue(store);
    resolveQueued(store, item.actionId, "approved", "owner", { now: T0 });
    // While paused the approval is not used: the action is queued again with "paused".
    const held = routeAction(store, "s", money, { paused: true });
    assert.equal(held.kind, "queued");
    assert.ok(held.decision.reasons.includes("paused"));
    assert.equal(
      store.events.filter((e) => e.type === "decision_grant_used").length,
      0,
    );
    // Reads still pass: a pause stops changes, not looking.
    assert.equal(
      routeAction(store, "s", input({ op: "task.get" }), { paused: true }).kind,
      "pass",
    );
    // After resume the original approval is still there and is used once.
    assert.equal(routeAction(store, "s", money).kind, "resumed");
  } finally {
    delete process.env.OCEAN_ROOT;
    await rm(root, { recursive: true, force: true });
  }
});

test("runAgent refuses to start while paused, and runs again after resume", async () => {
  const root = await workspace();
  try {
    let calls = 0;
    const runtime = createAgentRuntime({
      executeProvider: async () => {
        calls += 1;
        return { exitCode: 0, events: [], stderr: "" };
      },
    });
    const request = { profileName: "helper", prompt: "hi", cwd: root };
    pause("owner", undefined, T0);
    await assert.rejects(() => runAgent(request, runtime), OceanPausedError);
    assert.equal(calls, 0, "the provider was never reached");
    resume();
    await runAgent(request, runtime);
    assert.equal(calls, 1);
  } finally {
    delete process.env.OCEAN_ROOT;
    await rm(root, { recursive: true, force: true });
  }
});

test("scheduler: nothing is due while paused and no failure or retry is counted", async () => {
  const root = await workspace();
  try {
    let calls = 0;
    const runtime = createAgentRuntime({
      executeProvider: async () => {
        calls += 1;
        return { exitCode: 0, events: [], stderr: "" };
      },
    });
    await saveSchedule({
      id: "nightly",
      profile: "helper",
      prompt: "check",
      intervalMs: 60_000,
      nextRunAt: new Date(Date.now() - 1_000).toISOString(),
      enabled: true,
      guard: GUARD,
    });
    pause("owner", undefined, T0);
    assert.deepEqual(await runDueSchedules(root, runtime), []);
    assert.deepEqual(await runSchedulerWorkerOnce(root, runtime), []);
    assert.equal(calls, 0);
    const saved = JSON.parse(
      await readFile(path.join(root, SYSTEM_DIR, "schedules.json"), "utf8"),
    )[0];
    assert.equal(saved.attempts, undefined, "no attempt counted");
    assert.equal(saved.retryAt, undefined, "no backoff set");
    resume();
    assert.deepEqual(await runSchedulerWorkerOnce(root, runtime), ["nightly"]);
    assert.equal(calls, 1);
  } finally {
    delete process.env.OCEAN_ROOT;
    await rm(root, { recursive: true, force: true });
  }
});

test("task loop: a pause gives the iteration back and is not a failure", async () => {
  const root = await workspace();
  const repo = await mkdtemp(path.join(os.tmpdir(), "ocean-pause-repo-"));
  try {
    await writeFile(
      path.join(root, SYSTEM_DIR, "profiles", "writer.json"),
      JSON.stringify({
        name: "writer",
        provider: "claude",
        model: "sonnet",
        role: "writer",
        writePolicy: "workspace",
      }),
    );
    const shop = path.join(root, PROJECTS_DIR, "shop");
    await mkdir(path.join(shop, "tasks", "T-101"), { recursive: true });
    await writeFile(
      path.join(shop, "project.json"),
      JSON.stringify({ name: "shop", paths: [repo] }),
    );
    await writeFile(
      path.join(shop, "tasks", "T-101", "task.md"),
      "---\nid: T-101\ntitle: x\nstate: active\nproject: shop\n---\n\n## Next action\n\nx\n\n## Verification\n\n```\npnpm test\n```\n\n## Log\n\n",
    );
    await startTaskLoop({
      taskId: "T-101",
      profile: "writer",
      prompt: "work",
      cwd: repo,
      approved: true,
      guard: GUARD,
    });
    let calls = 0;
    const runtime = createAgentRuntime({
      executeProvider: async () => {
        calls += 1;
        return { exitCode: 0, events: [], stderr: "" };
      },
    });
    pause("owner", undefined, T0);
    await runTaskLoopsOnce(repo, runtime, {
      verifyRun: async () => ({ exitCode: 0 }),
    });
    const [loop] = await listTaskLoops();
    assert.equal(calls, 0);
    assert.equal(loop.status, "active");
    assert.equal(loop.iterations, 0, "the iteration was given back");
    assert.equal(loop.failures ?? 0, 0, "a pause is not a failure");
  } finally {
    delete process.env.OCEAN_ROOT;
    await rm(root, { recursive: true, force: true });
    await rm(repo, { recursive: true, force: true });
  }
});

test("api: GET /pause reads, POST /pause and /resume act, both publish an event", async () => {
  const root = await workspace();
  const events = createEventHub();
  const server = createApiServer({
    events,
    tokens: "reader@read=r-token,full-token",
    routes: apiRoutes({ events }),
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const call = async (route, method, token, body) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  const seen = [];
  const unsubscribe = events.subscribe((event) => seen.push(event.type));
  try {
    assert.equal((await call("/pause", "GET", "r-token")).body.paused, false);
    assert.equal(
      (await call("/pause", "POST", "r-token", {})).status,
      403,
      "a read token cannot pause",
    );
    assert.equal(
      (await call("/resume", "POST", "r-token")).status,
      403,
      "a read token cannot resume",
    );
    const paused = await call("/pause", "POST", "full-token", {
      reason: "x".repeat(500),
    });
    assert.equal(paused.status, 200);
    assert.equal(paused.body.paused, true);
    assert.equal(paused.body.reason.length, 200, "reason is capped");
    assert.equal(isPaused(), true);
    assert.equal((await call("/pause", "GET", "r-token")).body.paused, true);
    const resumed = await call("/resume", "POST", "full-token");
    assert.equal(resumed.body.paused, false);
    assert.equal(isPaused(), false);
    assert.deepEqual(seen, ["paused", "resumed"]);
  } finally {
    unsubscribe();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    delete process.env.OCEAN_ROOT;
    await rm(root, { recursive: true, force: true });
  }
});
