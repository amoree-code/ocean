import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spentTokens } from "@ocean/work/runs/session-tokens.js";
import {
  dispatchOnce,
  findReadyTask,
} from "@ocean/work/tasks/dispatch-task.js";

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const task = (extra = "") =>
  `---\nid: T-9\ntitle: demo\nstate: todo\nupdated: 2026-01-01\n${extra}---\n\n## Objective\n\nAdd a file.\n\n## Log\n\n- start\n`;

async function sandbox(frontmatter, body) {
  const base = await mkdtemp(path.join(os.tmpdir(), "ocean-dispatch-"));
  const repo = path.join(base, "repo");
  const tasksRoot = path.join(base, "tasks");
  await mkdir(repo);
  await mkdir(path.join(tasksRoot, "T-9"), { recursive: true });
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
    "-q",
    "-m",
    "init",
  );
  await writeFile(path.join(tasksRoot, "T-9", "task.md"), task(frontmatter));
  try {
    return await body({ base, repo, tasksRoot });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

const READY = "assignee: developer\ndispatch: ready\n";
const taskFile = (tasksRoot) => path.join(tasksRoot, "T-9", "task.md");

test("only a task with both assignee and dispatch ready is picked", () =>
  sandbox("assignee: developer\n", async ({ tasksRoot }) => {
    assert.equal(await findReadyTask(tasksRoot), null);
    await writeFile(taskFile(tasksRoot), task("dispatch: ready\n"));
    assert.equal(await findReadyTask(tasksRoot), null);
    await writeFile(taskFile(tasksRoot), task(READY));
    assert.equal((await findReadyTask(tasksRoot)).id, "T-9");
  }));

test("developer writes in a worktree, a different profile reviews, nothing is pushed", () =>
  sandbox(READY, async ({ base, repo, tasksRoot }) => {
    const mainBefore = git(repo, "rev-parse", "main");
    const calls = [];
    const run = async (input) => {
      calls.push(input);
      if (input.profile === "developer")
        await writeFile(path.join(input.cwd, "new.txt"), "hi\n");
      return {
        ok: true,
        text: input.profile === "reviewer" ? "VERDICT: approve\nok" : "done",
        tokens: 100,
      };
    };
    const result = await dispatchOnce({
      tasksRoot,
      repo,
      worktreesRoot: path.join(base, "wt"),
      run,
    });
    assert.equal(result.outcome, "reviewed");
    assert.equal(result.verdict, "approve");
    assert.deepEqual(
      calls.map((c) => c.profile),
      ["developer", "reviewer"],
    );
    assert.notEqual(calls[0].cwd, repo);
    // The reviewer is handed the real diff, not an empty one.
    assert.match(calls[1].prompt, /\+\+\+ b\/new\.txt/);
    assert.equal(git(result.worktree, "status", "--porcelain"), "");
    assert.match(
      git(result.worktree, "log", "-1", "--format=%s"),
      /agent\(T-9\)/,
    );
    assert.equal(git(repo, "rev-parse", "main"), mainBefore);
    assert.equal(git(repo, "remote").length, 0);
    const after = await readFile(taskFile(tasksRoot), "utf8");
    assert.match(after, /dispatch: awaiting-approval/);
    assert.match(after, /Not pushed/);
    assert.match(after, /spend: developer 100\/500000, reviewer 100\/500000/);
    assert.doesNotMatch(after, /claimed_by:/);
    assert.equal(await findReadyTask(tasksRoot), null);
  }));

test("the reviewer must not be the author", () =>
  sandbox(READY, async ({ base, repo, tasksRoot }) => {
    await assert.rejects(
      dispatchOnce({
        tasksRoot,
        repo,
        worktreesRoot: path.join(base, "wt"),
        run: async () => ({ ok: true, text: "", tokens: 0 }),
        reviewer: "developer",
      }),
      /must not be the author/,
    );
  }));

test("a developer that changes nothing fails the task and releases the claim", () =>
  sandbox(READY, async ({ base, repo, tasksRoot }) => {
    const result = await dispatchOnce({
      tasksRoot,
      repo,
      worktreesRoot: path.join(base, "wt"),
      run: async () => ({ ok: true, text: "", tokens: 0 }),
    });
    assert.equal(result.outcome, "failed");
    const after = await readFile(taskFile(tasksRoot), "utf8");
    assert.match(after, /dispatch: failed/);
    assert.doesNotMatch(after, /claimed_by:/);
  }));

test("a developer over its token budget fails the task before any review", () =>
  sandbox(READY, async ({ base, repo, tasksRoot }) => {
    const calls = [];
    const result = await dispatchOnce({
      tasksRoot,
      repo,
      worktreesRoot: path.join(base, "wt"),
      budgetFor: async () => 1000,
      run: async (input) => {
        calls.push(input);
        await writeFile(path.join(input.cwd, "new.txt"), "hi\n");
        return { ok: true, text: "done", tokens: 1001 };
      },
    });
    assert.equal(result.outcome, "failed");
    assert.match(result.reason, /over its token budget \(1001 of 1000\)/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].maxTokens, 1000);
    const after = await readFile(taskFile(tasksRoot), "utf8");
    assert.match(after, /spend: developer 1001\/1000/);
  }));

test("a running total counts each API message once", () => {
  const usage = { input_tokens: 5, cache_read_input_tokens: 100 };
  const message = (id, output_tokens) => ({
    type: "json",
    data: JSON.stringify({
      type: "assistant",
      message: { id, usage: { ...usage, output_tokens } },
    }),
  });
  assert.equal(
    spentTokens([message("a", 1), message("a", 10), message("b", 2)]),
    222,
  );
});
