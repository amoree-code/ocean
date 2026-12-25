import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { approveDispatch } from "@ocean/work/tasks/approve-dispatch.js";
import { dispatchOnce } from "@ocean/work/tasks/dispatch-task.js";
import { failureOutput } from "@ocean/work/tasks/failure-output.js";
import {
  protectedFiles,
  sandboxedRunner,
} from "@ocean/work/tasks/run-checks.js";

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

// A dispatched change in a repo with a bare origin; `changes` is what the developer writes.
async function dispatched({ changes = ["new.txt"], ...options }, body) {
  const base = await mkdtemp(path.join(os.tmpdir(), "ocean-checks-"));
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
  const prompts = {};
  try {
    const result = await dispatchOnce({
      tasksRoot,
      repo,
      worktreesRoot: path.join(base, "wt"),
      run: async (input) => {
        prompts[input.profile] = input.prompt;
        if (input.profile === "developer")
          for (const name of changes)
            await writeFile(path.join(input.cwd, name), "{}\n");
        return { ok: true, text: "VERDICT: approve", tokens: 1 };
      },
      ...options,
    });
    const approve = (yes) =>
      approveDispatch({
        taskId: "T-9",
        tasksRoot,
        repo,
        yes,
        openPr: async () => "https://example.test/pr/1",
      });
    await body({
      ...result,
      prompts,
      approve,
      file,
      task: await readFile(file, "utf8"),
      origin,
    });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

const fail = async () => ({ exitCode: 1, output: "FORMAT-ERROR in new.txt" });
const pass = async () => ({ exitCode: 0 });

test("a failed check reaches the reviewer and the preview, and cannot be approved", () =>
  dispatched(
    { checks: ["pnpm lint"], runCheck: fail },
    async ({ verdict, checks, prompts, approve, task, origin }) => {
      assert.equal(checks, "failed");
      assert.equal(verdict, "changes");
      assert.match(prompts.reviewer, /failed: pnpm lint/);
      assert.match(prompts.reviewer, /FORMAT-ERROR/);
      assert.match(task, /checks: failed/);
      assert.equal((await approve()).checks, "failed");
      await assert.rejects(approve(true), /its checks failed/);
      assert.doesNotMatch(git(origin, "branch"), /agent/);
    },
  ));

test("a passed check can be approved", () =>
  dispatched(
    { checks: ["pnpm lint"], runCheck: pass },
    async ({ checks, verdict, approve }) => {
      assert.equal(checks, "passed");
      assert.equal(verdict, "approve");
      assert.equal((await approve(true)).pushed, true);
    },
  ));

test("the preview shows the spend the dispatcher counted, or says it was not recorded", () =>
  dispatched({ runCheck: pass }, async ({ approve, file, task }) => {
    // One token each for the developer and the reviewer.
    assert.match(task, /spent_tokens: 2/);
    assert.equal((await approve()).cost, "2 tokens");
    await writeFile(file, task.replace(/^spent_tokens: .*\n/m, ""));
    assert.equal((await approve()).cost, "not recorded");
  }));

test("a change to a package file stops before anything runs", () => {
  let ran = 0;
  return dispatched(
    {
      checks: ["pnpm lint"],
      changes: ["package.json"],
      runCheck: async () => ({ exitCode: ran++ }),
    },
    async ({ checks, approve }) => {
      assert.equal(checks, "blocked");
      assert.equal(ran, 0);
      await assert.rejects(approve(true), /did not run/);
    },
  );
});

test("a refused check command is reported, not dropped", () =>
  dispatched(
    { checks: ["pnpm lint", "curl example.com"], runCheck: pass },
    async ({ checks, task }) => {
      assert.equal(checks, "blocked");
      assert.match(task, /refused check command: curl example\.com/);
    },
  ));

test("a failure far above the end of a log is still reported", () => {
  const log = `ok 1\nnot ok 2 - the broken one\n${"ok 3\n".repeat(5_000)}# fail 1\n`;
  const kept = failureOutput(log);
  assert.match(kept, /^not ok 2 - the broken one/);
  assert.match(kept, /# fail 1/);
  assert.ok(kept.length < 5_000);
});

test("protected paths", () => {
  assert.deepEqual(
    protectedFiles([
      "kernel/package.json",
      ".github/workflows/ci.yml",
      "a/.claude/settings.json",
      "lefthook.yml",
      "src/package.ts",
    ]),
    [
      "kernel/package.json",
      ".github/workflows/ci.yml",
      "a/.claude/settings.json",
      "lefthook.yml",
    ],
  );
});

test("the sandbox hides the home folder and the internet, and keeps localhost", {
  skip: process.platform !== "darwin" || process.env.IN_CHECKS_SANDBOX === "1",
}, async () => {
  const worktree = await mkdtemp(path.join(os.tmpdir(), "ocean-box-"));
  // Outside the worktree and outside every allowed path.
  const secret = path.join(os.homedir(), `.ocean-sandbox-probe-${process.pid}`);
  await writeFile(secret, "private");
  const run = (command) => sandboxedRunner(command, worktree);
  try {
    assert.equal((await run("echo ok > inside && cat inside")).exitCode, 0);
    const read = await run(`cat '${secret}'`);
    assert.notEqual(read.exitCode, 0);
    assert.match(read.output, /not permitted/);
    assert.notEqual((await run(`echo x >> '${secret}'`)).exitCode, 0);
    assert.notEqual(
      (await run("curl -sS -m 5 https://example.com")).exitCode,
      0,
    );
    const local = await run(
      `node -e "const s=require('node:http').createServer((q,r)=>r.end()).listen(0,'127.0.0.1',async()=>{await fetch('http://127.0.0.1:'+s.address().port);s.close()})"`,
    );
    assert.equal(local.exitCode, 0, local.output);
  } finally {
    await rm(secret, { force: true });
    await rm(worktree, { recursive: true, force: true });
  }
});

test("a final report is weighted by price: a cache read costs a tenth, output five times", async () => {
  const { spentTokens } = await import("@ocean/work/runs/session-tokens.js");
  const result = (usage) => ({
    type: "json",
    data: JSON.stringify({ type: "result", usage }),
  });
  assert.equal(
    spentTokens([
      result({
        input_tokens: 12,
        output_tokens: 2368,
        cache_read_input_tokens: 69754,
        cache_creation_input_tokens: 0,
      }),
    ]),
    // 12 + 5 * 2368 + 0.1 * 69754 (the 72134 a raw count called it)
    12 + 11840 + 6975,
  );
});

test("a lean read-only run loads no settings, plugins or MCP servers and gets only readers", async () => {
  const { claudeSdkOptions } = await import(
    "../dist/infrastructure/providers/claude-sdk.js"
  );
  const request = { prompt: "p", cwd: os.tmpdir(), readOnly: true };
  const lean = claudeSdkOptions({ ...request, lean: true }, "claude");
  assert.deepEqual(lean.settingSources, []);
  assert.deepEqual(lean.tools, ["Read", "Grep", "Glob"]);
  assert.deepEqual(lean.mcpServers, {});
  assert.equal(lean.permissionMode, "plan");
  // Without it, a read-only run keeps the user's own Claude Code settings.
  assert.equal(claudeSdkOptions(request, "claude").settingSources, undefined);
});

// A fix loop: `script` decides what each developer and reviewer call does, by profile and call.
const loop = (script, options = {}) => {
  const calls = [];
  const count = {};
  const run = async (input) => {
    calls.push(input);
    count[input.profile] = (count[input.profile] ?? 0) + 1;
    return script(input, count[input.profile]);
  };
  return { calls, options: { run, ...options } };
};
const writeFix = (input, name) => writeFile(path.join(input.cwd, name), "{}\n");

test("a failed check goes back to the developer, and the fix lands in the same commit", () => {
  let checkRuns = 0;
  const { calls, options } = loop(
    async (input, n) => {
      if (input.profile === "developer") await writeFix(input, `f${n}.txt`);
      return { ok: true, tokens: 10, text: "VERDICT: approve" };
    },
    {
      checks: ["pnpm lint"],
      runCheck: async () =>
        checkRuns++ === 0
          ? { exitCode: 1, output: "FORMAT-ERROR in f1.txt" }
          : { exitCode: 0 },
    },
  );
  return dispatched(options, async ({ rounds, verdict, checks, task }) => {
    assert.equal(rounds, 1);
    assert.equal(checks, "passed");
    assert.equal(verdict, "approve");
    assert.deepEqual(
      calls.map((c) => c.profile),
      ["developer", "reviewer", "developer", "reviewer"],
    );
    // The developer is told what failed, the reviewer sees the second diff in full.
    assert.match(calls[2].prompt, /fix round 1 of 2/);
    assert.match(calls[2].prompt, /FORMAT-ERROR in f1\.txt/);
    assert.match(calls[3].prompt, /f2\.txt/);
    assert.match(task, /fix_rounds: 1/);
    assert.match(
      task,
      /round 0: checks failed, review changes; round 1: checks passed, review approve/,
    );
    assert.match(
      task,
      /spend: developer 10, reviewer 10, developer 10, reviewer 10 \(of 300000\)/,
    );
  });
});

test("two fix rounds at most, and the result is one commit on the base", () => {
  const { calls, options } = loop(
    async (input, n) => {
      if (input.profile === "developer") await writeFix(input, `f${n}.txt`);
      return {
        ok: true,
        tokens: 1,
        text:
          input.profile === "reviewer"
            ? "VERDICT: changes\nstill wrong"
            : "done",
      };
    },
    { checks: [], runCheck: async () => ({ exitCode: 0 }) },
  );
  return dispatched(options, async ({ rounds, verdict, worktree, task }) => {
    assert.equal(rounds, 2);
    assert.equal(verdict, "changes");
    assert.equal(calls.filter((c) => c.profile === "developer").length, 3);
    assert.equal(
      git(worktree, "rev-list", "--count", "development..HEAD"),
      "1",
    );
    assert.equal(git(worktree, "status", "--porcelain"), "");
    assert.match(
      git(worktree, "show", "--stat", "--format=", "HEAD"),
      /f3\.txt/,
    );
    assert.match(task, /awaiting-approval/);
  });
});

test("an approved first round runs no fix round", () => {
  const { calls, options } = loop(async (input) => {
    if (input.profile === "developer") await writeFix(input, "a.txt");
    return { ok: true, tokens: 1, text: "VERDICT: approve" };
  });
  return dispatched(options, async ({ rounds, verdict }) => {
    assert.equal(rounds, 0);
    assert.equal(verdict, "approve");
    assert.equal(calls.length, 2);
  });
});

test("a protected-file change is not sent back to the developer", () => {
  const { calls, options } = loop(
    async (input) => {
      if (input.profile === "developer") await writeFix(input, "package.json");
      return { ok: true, tokens: 1, text: "VERDICT: approve" };
    },
    { checks: ["pnpm lint"], runCheck: pass },
  );
  return dispatched(options, async ({ checks, rounds }) => {
    assert.equal(checks, "blocked");
    assert.equal(rounds, 0);
    assert.equal(calls.filter((c) => c.profile === "developer").length, 1);
  });
});

test("a fix round that changes nothing stops the loop and keeps the reviewed commit", () => {
  const { calls, options } = loop(async (input, n) => {
    if (input.profile === "developer" && n === 1)
      await writeFix(input, "a.txt");
    return { ok: true, tokens: 1, text: "VERDICT: changes\nfix it" };
  });
  return dispatched(options, async ({ rounds, task, worktree }) => {
    assert.equal(rounds, 0);
    assert.equal(calls.length, 3);
    assert.match(task, /fix round 1: the developer changed nothing/);
    assert.equal(git(worktree, "status", "--porcelain"), "");
  });
});

test("the budget is one for the whole task: a fix round that overspends is dropped", () => {
  const { options } = loop(
    async (input, n) => {
      if (input.profile === "developer") await writeFix(input, `f${n}.txt`);
      return {
        ok: true,
        tokens: input.profile === "developer" && n === 2 ? 9_000 : 100,
        text: "VERDICT: changes\nfix it",
      };
    },
    { budgetFor: async () => 2_000 },
  );
  return dispatched(options, async ({ outcome, rounds, task, worktree }) => {
    assert.equal(outcome, "reviewed");
    assert.equal(rounds, 0);
    assert.match(
      task,
      /fix round 1 dropped: the developer went over the task token budget/,
    );
    // The half-done fix is gone: only the reviewed commit's file is left.
    assert.equal(git(worktree, "status", "--porcelain"), "");
    assert.match(
      git(worktree, "show", "--stat", "--format=", "HEAD"),
      /f1\.txt/,
    );
    assert.doesNotMatch(
      git(worktree, "show", "--stat", "--format=", "HEAD"),
      /f2\.txt/,
    );
  });
});
