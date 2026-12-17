import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { roleProblems } from "@ocean/work/tasks/agent-roles.js";
import { approveDispatch } from "@ocean/work/tasks/approve-dispatch.js";
import { dispatchOnce } from "@ocean/work/tasks/dispatch-task.js";
import { protectedFiles } from "@ocean/work/tasks/run-checks.js";
import { claudeSdkOptions } from "../dist/infrastructure/providers/claude-sdk.js";
import { worktreeWriteGuard } from "../dist/infrastructure/providers/worktree-write-guard.js";

// One test per row of the role table in docs/agent-cycle-plan.md: Owner, Chief of Staff,
// Developer, Checks, Reviewer, Dispatcher.

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const profile = (name, writePolicy, allowedCommands = []) => ({
  name,
  writePolicy,
  allowedCommands,
});

async function repoWithTask(body) {
  const base = await mkdtemp(path.join(os.tmpdir(), "ocean-roles-"));
  const repo = path.join(base, "repo");
  const tasksRoot = path.join(base, "tasks");
  const origin = path.join(base, "origin.git");
  const file = path.join(tasksRoot, "T-9", "task.md");
  await mkdir(repo);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(
    file,
    "---\nid: T-9\nupdated: 2026-01-01\nassignee: developer\ndispatch: ready\n---\n\n## Log\n\n- start\n",
  );
  git(base, "init", "-q", "--bare", origin);
  git(repo, "init", "-q", "-b", "development");
  git(repo, "remote", "add", "origin", origin);
  git(
    repo,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  );
  git(repo, "push", "-q", "origin", "development");
  const calls = [];
  const dispatch = (options = {}) =>
    dispatchOnce({
      tasksRoot,
      repo,
      worktreesRoot: path.join(base, "wt"),
      checks: [],
      run: async (input) => {
        calls.push({ profile: input.profile, readOnly: input.readOnly });
        if (input.profile === "developer")
          await writeFile(path.join(input.cwd, "new.txt"), "x\n");
        return { ok: true, text: "VERDICT: approve", tokens: 1 };
      },
      ...options,
    });
  try {
    await body({
      calls,
      dispatch,
      repo,
      origin,
      tasksRoot,
      task: () => readFile(file, "utf8"),
    });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

test("Owner: nothing leaves the machine until the owner approves with yes", () =>
  repoWithTask(async ({ dispatch, origin, tasksRoot, repo }) => {
    await dispatch();
    const heads = () => git(origin, "for-each-ref", "--format=%(refname)");
    assert.equal(heads(), "refs/heads/development");
    const preview = await approveDispatch({
      taskId: "T-9",
      tasksRoot,
      repo,
      yes: false,
    });
    assert.equal(preview.pushed, false);
    assert.equal(heads(), "refs/heads/development");
  }));

test("Chief of Staff: a profile that can write or run commands is not a chief of staff", () => {
  assert.deepEqual(
    roleProblems(
      "chief-of-staff",
      profile("chief-of-staff", "none", ["claude"]),
    ),
    [],
  );
  assert.match(
    roleProblems("chief-of-staff", profile("c", "workspace"))[0],
    /writePolicy workspace; a chief-of-staff needs none/,
  );
  assert.match(
    roleProblems("chief-of-staff", profile("c", "none", ["bash"]))[0],
    /allows commands \(bash\)/,
  );
  // A read-only run is given the readers and no shell, whatever the profile says.
  const options = claudeSdkOptions(
    { prompt: "p", cwd: os.tmpdir(), readOnly: true, lean: true },
    "claude",
  );
  assert.deepEqual(options.tools, ["Read", "Grep", "Glob"]);
  assert.equal(options.permissionMode, "plan");
});

test("Developer: writes its worktree only, has no shell, and its profile must say so", async () => {
  assert.deepEqual(
    roleProblems("developer", profile("developer", "workspace")),
    [],
  );
  assert.match(
    roleProblems("developer", profile("d", "none"))[0],
    /a developer needs workspace/,
  );
  assert.match(
    roleProblems("developer", profile("d", "workspace", ["pnpm", "git"]))[0],
    /allows commands \(pnpm, git\)/,
  );
  const guard = worktreeWriteGuard(os.tmpdir());
  assert.equal(
    (await guard("Write", { file_path: path.join(os.tmpdir(), "a.txt") }))
      .behavior,
    "allow",
  );
  assert.equal(
    (await guard("Write", { file_path: path.join(os.homedir(), "a.txt") }))
      .behavior,
    "deny",
  );
  assert.equal((await guard("Bash", { command: "git push" })).behavior, "deny");
});

test("Checks: only the project's list runs, and a change to what runs it stops first", () =>
  repoWithTask(async ({ dispatch, task }) => {
    // A command outside the allowed list is refused, not run; the project's list is the only source.
    let ran = 0;
    const result = await dispatch({
      checks: ["curl example.com"],
      runCheck: async () => {
        ran++;
        return { exitCode: 0 };
      },
    });
    assert.equal(result.checks, "blocked");
    assert.equal(ran, 0);
    assert.match(await task(), /refused check command: curl example\.com/);
    assert.deepEqual(
      protectedFiles(["package.json", ".github/ci.yml", "src/a.ts"]),
      ["package.json", ".github/ci.yml"],
    );
  }));

test("Reviewer: runs read-only, is never the author, and its profile cannot write", () =>
  repoWithTask(async ({ dispatch, calls }) => {
    await assert.rejects(
      dispatch({ reviewer: "developer" }),
      /must not be the author/,
    );
    await dispatch();
    assert.deepEqual(calls, [
      { profile: "developer", readOnly: false },
      { profile: "reviewer", readOnly: true },
    ]);
    assert.match(
      roleProblems("reviewer", profile("reviewer", "workspace"))[0],
      /a reviewer needs none/,
    );
  }));

test("Dispatcher: a profile outside its role stops the cycle before the task is claimed", () =>
  repoWithTask(async ({ dispatch, calls, task }) => {
    // Both profiles are writable: the developer fits its role, the reviewer does not.
    const roleCheck = async (name, role) =>
      roleProblems(role, profile(name, "workspace"));
    await assert.rejects(
      dispatch({ roleProblems: roleCheck }),
      /Not dispatched: reviewer has writePolicy workspace; a reviewer needs none/,
    );
    assert.equal(calls.length, 0);
    assert.match(await task(), /dispatch: ready/);
  }));

test("Dispatcher: approval never targets main", () =>
  repoWithTask(async ({ dispatch, tasksRoot, repo }) => {
    await dispatch();
    await assert.rejects(
      approveDispatch({
        taskId: "T-9",
        tasksRoot,
        repo,
        yes: true,
        base: "main",
      }),
      /never targets/,
    );
  }));
