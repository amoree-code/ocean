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
import { SYSTEM_DIR } from "@ocean/core/shared/paths.js";
import { createEventHub } from "@ocean/services/api/events.js";
import { createApiServer } from "@ocean/services/api/server.js";
import {
  assertNotPaused,
  isPaused,
  liftProfile,
  OceanPausedError,
  pause,
  pauseProfile,
  profilePause,
  resume,
} from "@ocean/work/runs/decision/pause.js";
import { runAgent } from "@ocean/work/runs/run-agent.js";
import {
  runDueSchedules,
  runSchedulerWorkerOnce,
  saveSchedule,
} from "../dist/application/scheduler/local-scheduler.js";
import {
  checkSpendCaps,
  spendCapStatus,
} from "../dist/application/spend/spend-caps.js";
import { createAgentRuntime } from "../dist/composition/runtime.js";
import { apiRoutes } from "../dist/interfaces/cli/api/routes.js";

// T-345 (Phase 4, slice 6): a USD cap per profile per local day. A profile at its cap is paused
// for the rest of the day and the owner is told once; other profiles keep running.

const T0 = Date.parse("2026-12-02T10:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const GUARD = {
  verify: "true",
  maxRuns: 100,
  budgetTokens: 1_000_000,
  noProgressRuns: 3,
  escalate: "inbox",
};

async function workspace() {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-caps-"));
  await mkdir(path.join(root, SYSTEM_DIR, "profiles"), { recursive: true });
  for (const name of ["helper", "other"])
    await writeFile(
      path.join(root, SYSTEM_DIR, "profiles", `${name}.json`),
      JSON.stringify({
        name,
        provider: "claude",
        role: "assistant",
        skills: [],
      }),
    );
  process.env.OCEAN_ROOT = root;
  process.env.OCEAN_CLAUDE_PROJECTS = path.join(root, "no-transcripts");
  return root;
}

async function cleanup(root) {
  delete process.env.OCEAN_ROOT;
  delete process.env.OCEAN_CLAUDE_PROJECTS;
  await rm(root, { recursive: true, force: true });
}

const record = (session, cost, at = T0) => ({ at, session, cost });
const sessions = [
  { profile: "helper", providerSessionId: "s-helper" },
  { profile: "other", providerSessionId: "s-other" },
];

function notifier() {
  const sent = [];
  const send = async (notification) => {
    sent.push(notification);
    return "sent";
  };
  return { sent, send };
}

const runtimeCounting = () => {
  const state = { calls: 0 };
  const runtime = createAgentRuntime({
    executeProvider: async () => {
      state.calls += 1;
      return { exitCode: 0, events: [], stderr: "" };
    },
  });
  return { state, runtime };
};

test("spend by profile: only today's spend through Ocean sessions counts; the cap pauses that profile and notifies once", async () => {
  const root = await workspace();
  try {
    const { sent, send } = notifier();
    const inputs = {
      now: T0,
      caps: { defaultUsd: 10, profiles: { helper: 5 } },
      sessions,
      records: [
        record("s-helper", 3),
        record("s-helper", 2.5),
        record("s-other", 9),
        record("s-unknown", 100),
        record("s-helper", 50, T0 - 2 * DAY),
      ],
    };
    const paused = await checkSpendCaps(send, inputs);
    assert.deepEqual(
      paused.map((item) => [item.profile, item.spent, item.cap]),
      [["helper", 5.5, 5]],
      "helper is over its own cap; other is under the default; unknown and old spend are ignored",
    );
    assert.equal(sent.length, 1);
    assert.equal(sent[0].kind, "spend-cap");
    assert.match(sent[0].title, /helper/);
    assert.equal(profilePause("helper", T0)?.status, "paused");
    assert.equal(profilePause("other", T0), null);
    const mode =
      (
        await stat(
          path.join(
            root,
            SYSTEM_DIR,
            "state",
            "paused-profiles",
            "p-helper.json",
          ),
        )
      ).mode & 0o777;
    if (process.platform !== "win32") assert.equal(mode, 0o600);

    // Checked again, it is already paused: no second pause, no second notification.
    assert.deepEqual(await checkSpendCaps(send, inputs), []);
    assert.equal(sent.length, 1);

    const status = await spendCapStatus(inputs);
    assert.deepEqual(
      status.items.map((item) => [
        item.profile,
        item.capUsd,
        item.spentUsd,
        item.state,
      ]),
      [
        ["helper", 5, 5.5, "paused"],
        ["other", 10, 9, "ok"],
      ],
    );
  } finally {
    await cleanup(root);
  }
});

test("lifting a cap pause holds for the day and the check does not pause it again", async () => {
  const root = await workspace();
  try {
    const { sent, send } = notifier();
    const inputs = {
      now: T0,
      caps: { profiles: { helper: 1 } },
      sessions,
      records: [record("s-helper", 4)],
    };
    await checkSpendCaps(send, inputs);
    assert.equal(profilePause("helper", T0)?.status, "paused");
    assert.equal(liftProfile("helper", T0)?.status, "lifted");
    assert.equal(profilePause("helper", T0)?.status, "lifted");
    assert.deepEqual(await checkSpendCaps(send, inputs), []);
    assert.equal(sent.length, 1, "the owner was told once");
    assert.equal(liftProfile("nobody", T0), null);
  } finally {
    await cleanup(root);
  }
});

test("a cap pause belongs to its own day: the next day it no longer applies and can be set again", async () => {
  const root = await workspace();
  try {
    const detail = { reason: "cap", spent: 6, cap: 5 };
    assert.equal(pauseProfile("helper", detail, T0).changed, true);
    assert.equal(pauseProfile("helper", detail, T0).changed, false);
    assert.equal(profilePause("helper", T0 + 2 * DAY), null);
    assert.equal(pauseProfile("helper", detail, T0 + 2 * DAY).changed, true);
  } finally {
    await cleanup(root);
  }
});

test("caps config: only positive finite numbers count, and no config means no caps", async () => {
  const root = await workspace();
  try {
    const inputs = { now: T0, sessions, records: [record("s-helper", 99)] };
    assert.deepEqual(
      (await spendCapStatus(inputs)).items,
      [],
      "no caps: nothing to report",
    );
    await mkdir(path.join(root, SYSTEM_DIR, "config"), { recursive: true });
    await writeFile(
      path.join(root, SYSTEM_DIR, "config", "spend-caps.json"),
      JSON.stringify({
        defaultUsd: "5",
        profiles: { helper: 3, other: -1, third: 0, fourth: null },
      }),
    );
    assert.deepEqual(
      (await spendCapStatus(inputs)).items.map((item) => [
        item.profile,
        item.capUsd,
      ]),
      [["helper", 3]],
    );
    await writeFile(
      path.join(root, SYSTEM_DIR, "config", "spend-caps.json"),
      "not json",
    );
    assert.deepEqual((await spendCapStatus(inputs)).items, []);
  } finally {
    await cleanup(root);
  }
});

test("a capped profile cannot start or resume a run; another profile and the owner's global state are untouched", async () => {
  const root = await workspace();
  try {
    const { state, runtime } = runtimeCounting();
    pauseProfile("helper", { reason: "cap", spent: 6, cap: 5 });
    assert.equal(isPaused("helper"), true);
    assert.equal(isPaused("other"), false);
    assert.equal(isPaused(), false, "the global switch is not set");
    await assert.rejects(
      () =>
        runAgent({ profileName: "helper", prompt: "hi", cwd: root }, runtime),
      (error) =>
        error instanceof OceanPausedError && /helper/.test(error.message),
    );
    assert.equal(state.calls, 0);
    await runAgent({ profileName: "other", prompt: "hi", cwd: root }, runtime);
    assert.equal(state.calls, 1);
    assert.throws(() => assertNotPaused("helper"), OceanPausedError);
    assert.doesNotThrow(() => assertNotPaused("other"));
    liftProfile("helper");
    await runAgent({ profileName: "helper", prompt: "hi", cwd: root }, runtime);
    assert.equal(state.calls, 2);
    // The global switch still covers every profile.
    pause("owner");
    assert.equal(isPaused("other"), true);
    resume();
  } finally {
    await cleanup(root);
  }
});

test("scheduler: a capped profile's schedule is skipped with no failure counted, another profile's runs", async () => {
  const root = await workspace();
  try {
    const { state, runtime } = runtimeCounting();
    const due = new Date(Date.now() - 1_000).toISOString();
    for (const profile of ["helper", "other"])
      await saveSchedule({
        id: `s-${profile}`,
        profile,
        prompt: "check",
        intervalMs: 60_000,
        nextRunAt: due,
        enabled: true,
        guard: GUARD,
      });
    pauseProfile("helper", { reason: "cap", spent: 6, cap: 5 });
    assert.deepEqual(await runSchedulerWorkerOnce(root, runtime), ["s-other"]);
    assert.equal(state.calls, 1);
    const saved = JSON.parse(
      await readFile(path.join(root, SYSTEM_DIR, "schedules.json"), "utf8"),
    );
    const helper = saved.find((item) => item.id === "s-helper");
    assert.equal(helper.attempts, undefined, "no attempt counted");
    assert.equal(helper.retryAt, undefined, "no backoff set");
    liftProfile("helper");
    const due2 = await runDueSchedules(root, runtime);
    assert.ok(due2.includes("s-helper"));
  } finally {
    await cleanup(root);
  }
});

test("api: GET /caps reads, POST /caps/:profile/lift acts and publishes, an unknown profile is 404", async () => {
  const root = await workspace();
  const events = createEventHub();
  const server = createApiServer({
    events,
    tokens: "reader@read=r-token,full-token",
    routes: apiRoutes({ events }),
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const call = async (route, method, token) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
    });
    return { status: response.status, body: await response.json() };
  };
  const seen = [];
  const unsubscribe = events.subscribe((event) => seen.push(event.type));
  try {
    await mkdir(path.join(root, SYSTEM_DIR, "config"), { recursive: true });
    await writeFile(
      path.join(root, SYSTEM_DIR, "config", "spend-caps.json"),
      JSON.stringify({ profiles: { helper: 5 } }),
    );
    pauseProfile("helper", { reason: "cap", spent: 6, cap: 5 });
    const status = await call("/caps", "GET", "r-token");
    assert.equal(status.status, 200);
    assert.deepEqual(
      status.body.items.map((item) => [item.profile, item.capUsd, item.state]),
      [["helper", 5, "paused"]],
    );
    assert.equal(
      (await call("/caps/helper/lift", "POST", "r-token")).status,
      403,
    );
    assert.equal(isPaused("helper"), true);
    assert.equal(
      (await call("/caps/nobody/lift", "POST", "full-token")).status,
      404,
    );
    const lifted = await call("/caps/helper/lift", "POST", "full-token");
    assert.equal(lifted.status, 200);
    assert.equal(lifted.body.status, "lifted");
    assert.equal(isPaused("helper"), false);
    assert.deepEqual(seen, ["cap-lifted"]);
  } finally {
    unsubscribe();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await cleanup(root);
  }
});
