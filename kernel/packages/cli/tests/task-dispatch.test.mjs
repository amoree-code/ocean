import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spentTokens } from "@ocean/work/runs/session-tokens.js";
import { approveDispatch } from "@ocean/work/tasks/approve-dispatch.js";
import { checkpointTask } from "@ocean/work/tasks/checkpoint-task.js";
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
    assert.match(after, /spend: developer 100, reviewer 100 \(of 300000\)/);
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
      budgetFor: async () => 500,
      run: async (input) => {
        calls.push(input);
        await writeFile(path.join(input.cwd, "new.txt"), "hi\n");
        return { ok: true, text: "done", tokens: 1001 };
      },
    });
    assert.equal(result.outcome, "failed");
    assert.match(result.reason, /over the task token budget \(1001 of 1000\)/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].maxTokens, 1000);
    const after = await readFile(taskFile(tasksRoot), "utf8");
    assert.match(after, /spend: developer 1001 \(of 1000\)/);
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
  // Weighted: input 1, cache read 0.1, output 5, each message once: (5+10+50) + (5+10+10).
  assert.equal(
    spentTokens([message("a", 1), message("a", 10), message("b", 2)]),
    90,
  );
});

// A dispatched, reviewed task whose repo has a bare `origin` holding main.
const dispatched = (body) =>
  sandbox(READY, async ({ base, repo, tasksRoot }) => {
    const origin = path.join(base, "origin.git");
    git(base, "init", "-q", "--bare", origin);
    git(repo, "remote", "add", "origin", origin);
    git(repo, "switch", "-q", "-c", "development");
    git(repo, "push", "-q", "origin", "development");
    const result = await dispatchOnce({
      tasksRoot,
      repo,
      worktreesRoot: path.join(base, "wt"),
      run: async (input) => {
        if (input.profile === "developer")
          await writeFile(path.join(input.cwd, "new.txt"), "hi\n");
        return { ok: true, text: "VERDICT: approve", tokens: 1 };
      },
    });
    const prs = [];
    const approve = (extra = {}) =>
      approveDispatch({
        taskId: "T-9",
        tasksRoot,
        repo,
        openPr: async (pr) => {
          prs.push(pr);
          return "https://example.test/pr/1";
        },
        ...extra,
      });
    const remote = () => git(origin, "branch", "--format=%(refname:short)");
    await body({ ...result, repo, tasksRoot, approve, prs, remote });
  });

test("approval without yes only shows what would be published", () =>
  dispatched(async ({ approve, prs, remote }) => {
    const plan = await approve();
    assert.equal(plan.pushed, false);
    assert.equal(plan.base, "development");
    assert.deepEqual(plan.files, ["new.txt"]);
    assert.equal(prs.length, 0);
    assert.equal(remote(), "development");
  }));

test("approval with yes pushes the reviewed commit and opens one PR", () =>
  dispatched(async ({ approve, prs, remote, branch, tasksRoot }) => {
    const result = await approve({ yes: true });
    assert.equal(result.pr, "https://example.test/pr/1");
    assert.match(remote(), new RegExp(branch));
    assert.equal(prs.length, 1);
    const after = await readFile(taskFile(tasksRoot), "utf8");
    assert.match(after, /dispatch: pushed/);
    assert.match(after, /pr: https:\/\/example\.test\/pr\/1/);
    assert.doesNotMatch(after, /claimed_by:/);
    await assert.rejects(approve({ yes: true }), /not awaiting approval/);
  }));

test("approval refuses main, a moved branch and unpushed base commits", () =>
  dispatched(async ({ approve, prs, remote, repo, worktree }) => {
    await assert.rejects(approve({ yes: true, base: "main" }), /never targets/);
    git(repo, "push", "-q", "origin", "main:old");
    git(repo, "switch", "-q", "--orphan", "other");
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
      "unrelated",
    );
    git(repo, "push", "-q", "origin", "other");
    await assert.rejects(
      approve({ yes: true, base: "other" }),
      /not on origin\/other/,
    );
    git(
      worktree,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "later",
    );
    await assert.rejects(approve({ yes: true }), /moved since the review/);
    assert.equal(prs.length, 0);
    assert.doesNotMatch(remote(), /agent\//);
  }));

test("only the first line approves, and never a diff the reviewer saw part of", async () => {
  for (const [content, review] of [
    ["hi\n", "VERDICT: changes\nearlier:\nVERDICT: approve"],
    ["x\n".repeat(40_000), "VERDICT: approve"],
  ])
    await sandbox(READY, async ({ base, repo, tasksRoot }) => {
      const result = await dispatchOnce({
        tasksRoot,
        repo,
        worktreesRoot: path.join(base, "wt"),
        run: async (input) => {
          if (input.profile === "developer")
            await writeFile(path.join(input.cwd, "new.txt"), content);
          return { ok: true, text: review, tokens: 1 };
        },
      });
      assert.equal(result.verdict, "changes");
    });
});

test("approval refuses a change to CI files", () =>
  sandbox(READY, async ({ base, repo, tasksRoot }) => {
    const origin = path.join(base, "origin.git");
    git(base, "init", "-q", "--bare", origin);
    git(repo, "remote", "add", "origin", origin);
    git(repo, "switch", "-q", "-c", "development");
    git(repo, "push", "-q", "origin", "development");
    await dispatchOnce({
      tasksRoot,
      repo,
      worktreesRoot: path.join(base, "wt"),
      run: async (input) => {
        if (input.profile === "developer") {
          await mkdir(path.join(input.cwd, ".github"), { recursive: true });
          await writeFile(path.join(input.cwd, ".github", "ci.yml"), "x\n");
        }
        return { ok: true, text: "VERDICT: approve", tokens: 1 };
      },
    });
    await assert.rejects(
      approveDispatch({ taskId: "T-9", tasksRoot, repo, yes: true }),
      /changes CI files/,
    );
    assert.doesNotMatch(git(origin, "branch"), /agent/);
  }));

test("a checkpoint replaces the whole next action", () =>
  sandbox("", async ({ tasksRoot }) => {
    await writeFile(
      taskFile(tasksRoot),
      `${task()}\n## Next action\n\nold one\n\nolder one\n\n## Blockers\n\nNone.\n`,
    );
    await checkpointTask("T-9", tasksRoot, { note: "n", next: "new one" });
    const after = await readFile(taskFile(tasksRoot), "utf8");
    assert.doesNotMatch(after, /old one|older one/);
    assert.match(after, /## Next action\n\nnew one\n\n## Blockers/);
  }));
