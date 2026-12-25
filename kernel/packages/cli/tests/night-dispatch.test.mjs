import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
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
import { profileIdentity } from "@ocean/core/domain/profiles/profile.js";
import { validateProfile } from "@ocean/core/domain/profiles/profile-validator.js";
import { loadProfile } from "@ocean/core/profiles/profile-loader.js";
import { pause, resume } from "@ocean/work/runs/decision/pause.js";
import {
  dispatchNight,
  NightBusyError,
  nightOf,
} from "@ocean/work/tasks/night-dispatch.js";
import {
  nightProjects,
  recordNight,
} from "@ocean/work/tasks/night-projects.js";
import { keepAwakeAtNight } from "../dist/infrastructure/process/keep-awake.js";

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const NIGHT = {
  autonomy: "dispatch",
  nightBudget: 100_000,
  nightWindow: "22:00-06:00",
};
const at = (day, hour, minute = 0) => new Date(2026, 0, day, hour, minute);

async function sandbox(tasks, body) {
  const base = await mkdtemp(path.join(os.tmpdir(), "ocean-night-"));
  const before = process.env.OCEAN_ROOT;
  process.env.OCEAN_ROOT = path.join(base, "root");
  const repo = path.join(base, "repo");
  const tasksRoot = path.join(base, "tasks");
  await mkdir(repo);
  git(repo, "init", "-q", "-b", "main");
  await writeFile(path.join(repo, "a.txt"), "a\n");
  git(repo, "add", "-A");
  git(
    repo,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-qm",
    "init",
  );
  for (const [id, fields] of Object.entries(tasks)) {
    await mkdir(path.join(tasksRoot, id), { recursive: true });
    await writeFile(
      path.join(tasksRoot, id, "task.md"),
      `---\nid: ${id}\ntitle: demo\nstate: todo\nupdated: 2026-01-01\n${fields}---\n\n## Objective\n\nAdd a file.\n\n## Log\n\n- start\n`,
    );
  }
  const calls = [];
  const night = (options = {}) =>
    dispatchNight({
      tasksRoot,
      repo,
      worktreesRoot: path.join(base, "wt"),
      yes: true,
      now: () => at(2, 23),
      loadProfile: async () => NIGHT,
      run: async (request) => {
        calls.push(request);
        if (!request.readOnly)
          await writeFile(path.join(request.cwd, "new.txt"), "hi\n");
        return { ok: true, text: "VERDICT: approve", tokens: 15_000 };
      },
      ...options,
    });
  try {
    await body({ base, night, calls, tasksRoot, repo });
  } finally {
    if (before === undefined) delete process.env.OCEAN_ROOT;
    else process.env.OCEAN_ROOT = before;
    // Windows can hold a stopped process's files for a moment (EBUSY), so removal retries.
    await rm(base, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    });
  }
}
const READY = "assignee: developer\ndispatch: ready\n";

test("autonomy is off by default, and dispatch needs a window and a budget", () => {
  const base = { name: "p", provider: "claude", role: "developer" };
  const plain = validateProfile(base);
  assert.equal(plain.autonomy, undefined);
  assert.throws(
    () => validateProfile({ ...base, autonomy: "dispatch" }),
    /nightBudget/,
  );
  for (const bad of [
    { nightWindow: "22:00-22:00" },
    { nightWindow: "25:00-06:00" },
    { nightBudget: 10 },
    { autonomy: "all" },
  ])
    assert.throws(() => validateProfile({ ...base, ...NIGHT, ...bad }));
  const night = validateProfile({ ...base, ...NIGHT });
  assert.notEqual(profileIdentity(night), profileIdentity(plain));
});

test("a child profile does not inherit autonomy", () =>
  sandbox({}, async () => {
    const dir = path.join(process.env.OCEAN_ROOT, "bridge", "profiles");
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "parent.md"),
      '---\nname: parent\nprovider: claude\nrole: developer\nautonomy: dispatch\nnightBudget: 100000\nnightWindow: "22:00-06:00"\n---\n\nHi.\n',
    );
    await writeFile(
      path.join(dir, "child.md"),
      "---\nname: child\nextends: parent\n---\n\nHi.\n",
    );
    const parent = await loadProfile("parent");
    assert.equal(parent.autonomy, "dispatch");
    assert.equal(parent.nightWindow, "22:00-06:00");
    assert.equal(parent.nightBudget, 100_000);
    const child = await loadProfile("child");
    assert.equal(child.role, "developer");
    for (const field of ["autonomy", "nightBudget", "nightWindow"])
      assert.equal(child[field], undefined, field);
  }));

test("the hours after midnight belong to the night before", () => {
  const w = "22:00-06:00";
  assert.equal(nightOf(at(2, 23), w), "2026-01-02");
  assert.equal(nightOf(at(3, 2), w), "2026-01-02");
  assert.equal(nightOf(at(3, 2), "01:00-05:00"), "2026-01-03");
});

test("without yes nothing starts, and a held task says why", () =>
  sandbox({ "T-1": READY }, async ({ night, calls }) => {
    assert.deepEqual(await night({ yes: false }), [
      { id: "T-1", profile: "developer" },
    ]);
    const held = async (options) => (await night(options))[0].held;
    assert.match(await held({ now: () => at(2, 12) }), /outside the night/);
    assert.match(await held({ loadProfile: async () => ({}) }), /autonomy off/);
    assert.match(
      await held({ loadProfile: async () => ({ ...NIGHT, autonomy: "read" }) }),
      /autonomy read/,
    );
    const paused = path.join(process.env.OCEAN_ROOT, "bridge", "state");
    await mkdir(paused, { recursive: true });
    await writeFile(path.join(paused, "paused"), "{}");
    assert.match(await held(), /paused/);
    assert.equal(calls.length, 0);
  }));

test("ready tasks run one after the other until the night budget is too low", () =>
  sandbox(
    { "T-1": READY, "T-2": READY, "T-3": READY, "T-4": "state2: x\n" },
    async ({ night, calls, repo, tasksRoot }) => {
      const first = await night();
      // Two tasks spend 60,000 of 100,000; 40,000 is under what a task needs.
      assert.deepEqual(
        first.map((t) => t.result?.outcome ?? "held"),
        ["reviewed", "reviewed", "held"],
      );
      assert.match(first[2].held, /40000 of 100000 night tokens left/);
      assert.equal(calls[0].maxTokens, 100_000);
      assert.equal(calls[2].maxTokens, 70_000);
      assert.match(
        await readFile(path.join(tasksRoot, "T-1", "task.md"), "utf8"),
        /dispatch: awaiting-approval/,
      );
      assert.equal(git(repo, "remote"), "");
      // The same night after midnight is still spent; the next night is not.
      assert.match((await night({ now: () => at(3, 2) }))[0].held, /tokens/);
      const next = await night({ now: () => at(3, 23) });
      assert.equal(next[0].id, "T-3");
      assert.equal(next[0].result.outcome, "reviewed");
    },
  ));

test("a run that breaks counts as all it was allowed", () =>
  sandbox({ "T-1": READY, "T-2": READY }, async ({ night }) => {
    const broken = await night({
      run: async () => {
        throw new Error("boom");
      },
    });
    assert.equal(broken[0].result.outcome, "failed");
    assert.match(broken[1].held, /0 of 100000/);
  }));

test("the window closing during a task lets it finish and holds the next", () =>
  sandbox({ "T-1": READY, "T-2": READY }, async ({ night }) => {
    let hour = 5;
    const tasks = await night({
      now: () => at(5, hour),
      run: async (request) => {
        hour = 7;
        if (!request.readOnly)
          await writeFile(path.join(request.cwd, "new.txt"), "hi\n");
        return { ok: true, text: "VERDICT: approve", tokens: 1 };
      },
    });
    assert.equal(tasks[0].result.outcome, "reviewed");
    assert.match(tasks[1].held, /outside the night window/);
  }));

test("a refused task does not stop the next, and a second loop is refused", () =>
  sandbox({ "T-1": READY, "T-2": READY }, async ({ night }) => {
    let checked = 0;
    let second;
    const tasks = await night({
      roleProblems: async () => (checked++ === 0 ? ["wrong role"] : []),
      run: async (request) => {
        second ??= await night().catch((error) => error);
        if (!request.readOnly)
          await writeFile(path.join(request.cwd, "new.txt"), "hi\n");
        return { ok: true, text: "VERDICT: approve", tokens: 1 };
      },
    });
    assert.match(tasks[0].held, /wrong role/);
    assert.equal(tasks[1].result.outcome, "reviewed");
    assert.match(second.message, /already running/);
    const lock = path.join(
      process.env.OCEAN_ROOT,
      "bridge/state/night-dispatch.lock",
    );
    await assert.rejects(stat(lock), "the lock is released");
    // A lock left by a dead process does not block the night.
    await writeFile(lock, "999999999");
    assert.deepEqual(
      (await night()).map((t) => t.id),
      ["T-1"],
    );
  }));

test("an unreadable spend record starts nothing", () =>
  sandbox({ "T-1": READY }, async ({ night, calls }) => {
    const dir = path.join(process.env.OCEAN_ROOT, "bridge", "state");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "night-dispatch.json"), "not json");
    await assert.rejects(night(), /cannot be read/);
    assert.equal(calls.length, 0);
  }));

test("a run counts as all it was allowed while it runs, so a killed one stays counted", () =>
  sandbox({ "T-1": READY }, async ({ night }) => {
    const spent = async () =>
      JSON.parse(
        await readFile(
          path.join(process.env.OCEAN_ROOT, "bridge/state/night-dispatch.json"),
          "utf8",
        ),
      ).developer.tokens;
    const during = [];
    await night({
      run: async (request) => {
        during.push(await spent());
        if (!request.readOnly)
          await writeFile(path.join(request.cwd, "new.txt"), "hi\n");
        return { ok: true, text: "VERDICT: approve", tokens: 10_000 };
      },
    });
    assert.deepEqual(during, [100_000, 100_000]);
    assert.equal(await spent(), 20_000);
  }));

async function project(id, paths, fields = READY) {
  const dir = path.join(process.env.OCEAN_ROOT, "04-projects", "personal", id);
  await mkdir(path.join(dir, "tasks", "T-1"), { recursive: true });
  await writeFile(
    path.join(dir, "project.json"),
    JSON.stringify({
      id,
      name: id,
      paths,
      created: "2026-01-01T00:00:00.000Z",
      autoRegistered: false,
    }),
  );
  await writeFile(
    path.join(dir, "tasks", "T-1", "task.md"),
    `---\nid: T-1\ntitle: demo\nstate: todo\nupdated: 2026-01-01\n${fields}---\n\n## Objective\n\nX.\n\n## Log\n\n- start\n`,
  );
}

test("every project with a ready task runs in its own repository", () =>
  sandbox({}, async ({ repo, base }) => {
    await project("alpha", [repo]);
    await project("beta", [repo, base]);
    await project("delta", [base]);
    await project("gamma", [repo], "");
    await project("omega", [repo]);
    const asked = [];
    const run = (busyAt) =>
      nightProjects(async (id, root) => {
        if (id === busyAt) throw new NightBusyError("busy");
        asked.push([id, path.basename(root)]);
        return [{ id: "T-1", profile: "developer", held: "why" }];
      });
    const rows = await run();
    assert.deepEqual(asked, [
      ["alpha", "repo"],
      ["omega", "repo"],
    ]);
    assert.deepEqual(
      rows.map((row) => row.project),
      ["alpha", "beta", "delta", "omega"],
    );
    assert.equal(rows[0].held, "why");
    assert.match(rows[1].error, /beta has 2 paths/);
    assert.match(rows[2].error, /git/);
    // Another loop at work ends the pass without an error of its own.
    assert.deepEqual(await run("alpha"), []);
  }));

const runsLog = () =>
  path.join(process.env.OCEAN_ROOT, "bridge", "state", "night-runs.log");

test("the run log keeps a line only when something changed", () =>
  sandbox({}, async () => {
    const row = (held) => [{ project: "p", id: "T-1", profile: "d", held }];
    await recordNight([]);
    await assert.rejects(stat(runsLog()));
    for (const held of ["a", "a", "b", "a"]) await recordNight(row(held));
    const lines = (await readFile(runsLog(), "utf8")).trim().split("\n");
    assert.deepEqual(
      lines.map((line) => JSON.parse(line).tasks[0].held),
      ["a", "b", "a"],
    );
  }));

test("the Mac is kept awake only while an opted-in profile's window is open", () =>
  sandbox({}, async () => {
    const dir = path.join(process.env.OCEAN_ROOT, "bridge", "profiles");
    await mkdir(dir, { recursive: true });
    const profile = (name, fields = "") =>
      writeFile(
        path.join(dir, `${name}.md`),
        `---\nname: ${name}\nprovider: claude\nrole: developer\n${fields}---\n\nHi.\n`,
      );
    const started = [];
    const ask = (now, platform = "darwin") =>
      keepAwakeAtNight({
        platform,
        now,
        start: (command, args) => started.push([command, ...args]),
      });

    await profile("plain");
    await writeFile(path.join(dir, "broken.md"), "---\nname: other\n---\n");
    assert.equal(await ask(at(5, 23)), false);

    await profile(
      "worker",
      'autonomy: dispatch\nnightBudget: 100000\nnightWindow: "22:00-06:00"\n',
    );
    assert.equal(await ask(at(5, 21, 59)), false);
    assert.equal(await ask(at(6, 6)), false);
    assert.equal(await ask(at(5, 23), "linux"), false);
    pause("test");
    assert.equal(await ask(at(5, 23)), false);
    resume();
    assert.deepEqual(started, []);

    assert.equal(await ask(at(5, 22)), true);
    assert.equal(await ask(at(6, 5, 59)), true);
    // -s: only on AC power; -t outlives the 10-minute tick; -w ends with the service.
    const call = [
      "/usr/bin/caffeinate",
      "-s",
      "-t",
      "660",
      "-w",
      String(process.pid),
    ];
    assert.deepEqual(started, [call, call]);
  }));

test("the service starts the night loop, and a profile that did not opt in is held", () =>
  sandbox({}, async ({ base, repo }) => {
    await project("alpha", [repo]);
    const { OCEAN_NO_PULL_ON_START: _off, ...inherited } = process.env;
    const home = path.join(base, "home");
    await mkdir(home);
    const child = spawn(
      process.execPath,
      [path.join(import.meta.dirname, "..", "dist", "main.js"), "service"],
      {
        stdio: "ignore",
        env: {
          ...inherited,
          HOME: home,
          USERPROFILE: home,
          OCEAN_API_TOKEN: "test-token",
          OCEAN_API_PORT: "0",
          OCEAN_SERVICE_TEST_SHUTDOWN_MS: "8000",
        },
      },
    );
    const exited = new Promise((resolve) => child.once("exit", resolve));
    let log = "";
    for (const end = Date.now() + 20_000; !log && Date.now() < end; ) {
      log = await readFile(runsLog(), "utf8").catch(() => "");
      if (!log) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await exited;
    const [row] = JSON.parse(log.split("\n")[0]).tasks;
    assert.equal(row.project, "alpha");
    assert.ok(row.held, JSON.stringify(row));
    assert.match(
      await readFile(
        path.join(
          process.env.OCEAN_ROOT,
          "04-projects/personal/alpha/tasks/T-1/task.md",
        ),
        "utf8",
      ),
      /dispatch: ready/,
    );
  }));
