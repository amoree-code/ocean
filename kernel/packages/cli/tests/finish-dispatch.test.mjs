import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { approveDispatch } from "@ocean/work/tasks/approve-dispatch.js";
import { dispatchOnce } from "@ocean/work/tasks/dispatch-task.js";
import { finishDispatch } from "@ocean/work/tasks/finish-dispatch.js";

// Slice 5: after the owner merged the PR, nothing of the dispatch is left behind.

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

// A dispatched and approved task, so it is `pushed` with a PR on record.
async function pushed(body) {
  const base = await mkdtemp(path.join(os.tmpdir(), "ocean-finish-"));
  const repo = path.join(base, "repo");
  const tasksRoot = path.join(base, "tasks");
  const origin = path.join(base, "origin.git");
  const file = path.join(tasksRoot, "T-9", "task.md");
  await mkdir(repo);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(
    file,
    "---\nid: T-9\nupdated: 2026-01-01\nassignee: developer\ndispatch: ready\n---\n\n## Scope\n\n- [ ] later\n\n## Definition of done\n\n- [ ] first\n- [ ] second\n\n## Log\n\n- start\n",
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
  try {
    const result = await dispatchOnce({
      tasksRoot,
      repo,
      worktreesRoot: path.join(base, "wt"),
      checks: [],
      run: async (input) => {
        if (input.profile === "developer")
          await writeFile(path.join(input.cwd, "new.txt"), "x\n");
        return { ok: true, text: "VERDICT: approve", tokens: 1 };
      },
    });
    await approveDispatch({
      taskId: "T-9",
      tasksRoot,
      repo,
      yes: true,
      openPr: async () => "https://example.test/pr/1",
    });
    await body({
      ...result,
      repo,
      tasksRoot,
      task: () => readFile(file, "utf8"),
      finish: (options = {}) =>
        finishDispatch({ taskId: "T-9", tasksRoot, repo, ...options }),
    });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

test("a merged PR leaves no worktree and no local branch, and the task is closed", () =>
  pushed(async ({ finish, worktree, branch, repo, task }) => {
    assert.ok(existsSync(worktree));
    const closing = [];
    const result = await finish({
      prMerged: async () => true,
      complete: async (id) => {
        closing.push(id);
      },
    });
    assert.equal(existsSync(worktree), false);
    assert.equal(git(repo, "branch", "--list", branch), "");
    assert.equal(git(repo, "worktree", "list").split("\n").length, 1);
    assert.deepEqual(closing, ["T-9"]);
    assert.equal(result.closed, true);
    assert.match(await task(), /dispatch: merged/);
  }));

test("a PR that is not merged removes nothing", () =>
  pushed(async ({ finish, worktree, branch, repo, task }) => {
    await assert.rejects(
      finish({ prMerged: async () => false }),
      /not merged yet/,
    );
    assert.ok(existsSync(worktree));
    assert.notEqual(git(repo, "branch", "--list", branch), "");
    assert.match(await task(), /dispatch: pushed/);
  }));

test("a branch with work after the reviewed commit is kept", () =>
  pushed(async ({ finish, worktree, branch, repo }) => {
    await writeFile(path.join(worktree, "late.txt"), "late\n");
    git(worktree, "add", "-A");
    git(
      worktree,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "-m",
      "late",
    );
    await assert.rejects(
      finish({ prMerged: async () => true }),
      /moved since the reviewed commit/,
    );
    assert.ok(existsSync(worktree));
    assert.notEqual(git(repo, "branch", "--list", branch), "");
  }));

const lateCommit = async (worktree) => {
  await writeFile(path.join(worktree, "late.txt"), "late\n");
  git(worktree, "add", "-A");
  git(
    worktree,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "-m",
    "late",
  );
};

test("follow-up commits that are already in the remote base do not stop the cleanup", () =>
  pushed(async ({ finish, worktree, branch, repo, task }) => {
    await lateCommit(worktree);
    git(worktree, "push", "-q", "origin", `${branch}:development`);
    const result = await finish({
      prMerged: async () => true,
      complete: async () => {},
    });
    assert.equal(existsSync(worktree), false);
    assert.equal(git(repo, "branch", "--list", branch), "");
    assert.equal(result.closed, true);
    assert.match(await task(), /dispatch: merged/);
  }));

test("a rewritten branch is kept even when its head is in the remote base", () =>
  pushed(async ({ finish, worktree, branch, repo }) => {
    git(worktree, "reset", "-q", "--hard", "HEAD~1");
    await lateCommit(worktree);
    git(worktree, "push", "-q", "origin", `${branch}:development`);
    await assert.rejects(
      finish({ prMerged: async () => true }),
      /moved since the reviewed commit/,
    );
    assert.ok(existsSync(worktree));
    assert.notEqual(git(repo, "branch", "--list", branch), "");
  }));

test("a task whose completion is refused is cleaned up but reported open", () =>
  pushed(async ({ finish, worktree }) => {
    const result = await finish({
      prMerged: async () => true,
      complete: async () => {
        throw new Error("Cannot complete T-9: unchecked acceptance criteria");
      },
    });
    assert.equal(existsSync(worktree), false);
    assert.equal(result.closed, false);
    assert.match(result.why, /unchecked acceptance criteria/);
  }));

test("a task that was never pushed has nothing to finish", () =>
  pushed(async ({ finish, tasksRoot }) => {
    const file = path.join(tasksRoot, "T-9", "task.md");
    await writeFile(
      file,
      (await readFile(file, "utf8")).replace(
        "dispatch: pushed",
        "dispatch: awaiting-approval",
      ),
    );
    await assert.rejects(
      finish({ prMerged: async () => true }),
      /no pushed dispatch/,
    );
  }));

test("unticked definition-of-done items are listed, and left unticked", () =>
  pushed(async ({ finish, task }) => {
    const result = await finish({
      prMerged: async () => true,
      complete: async () => {
        throw new Error("unchecked acceptance criteria");
      },
    });
    assert.deepEqual(result.unconfirmed, ["first", "second"]);
    assert.match(await task(), /- \[ \] first\n- \[ \] second/);
  }));

test("finishing again with done ticks only the definition of done and closes", () =>
  pushed(async ({ finish, task }) => {
    await finish({ prMerged: async () => true });
    const result = await finish({
      prMerged: async () => true,
      done: true,
      complete: async () => {},
    });
    assert.equal(result.closed, true);
    assert.equal(result.unconfirmed, undefined);
    const source = await task();
    assert.match(source, /- \[x\] first\n- \[x\] second/);
    assert.match(source, /- \[ \] later/);
    assert.match(source, /owner confirmed the definition of done \(2 items\)/);
    assert.equal(source.match(/is merged; removed/g).length, 1);
  }));

test("done changes nothing while the PR is not merged", () =>
  pushed(async ({ finish, task }) => {
    await assert.rejects(
      finish({ prMerged: async () => false, done: true }),
      /not merged yet/,
    );
    assert.match(await task(), /- \[ \] first/);
  }));
