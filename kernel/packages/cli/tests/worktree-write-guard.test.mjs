import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { claudeSdkOptions } from "../dist/infrastructure/providers/claude-sdk.js";
import { worktreeWriteGuard } from "../dist/infrastructure/providers/worktree-write-guard.js";

async function sandbox(body) {
  const base = await mkdtemp(path.join(os.tmpdir(), "ocean-wt-guard-"));
  const root = path.join(base, "wt");
  const outside = path.join(base, "outside");
  await mkdir(root);
  await mkdir(outside);
  try {
    return await body({ root, outside });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

test("a write inside the worktree is allowed", () =>
  sandbox(async ({ root }) => {
    const guard = worktreeWriteGuard(root);
    const inside = await guard("Write", {
      file_path: path.join(root, "a/b.txt"),
    });
    assert.equal(inside.behavior, "allow");
    const relative = await guard("Edit", { file_path: "src/x.ts" });
    assert.equal(relative.behavior, "allow");
  }));

test("a write outside the worktree is refused", () =>
  sandbox(async ({ root, outside }) => {
    const guard = worktreeWriteGuard(root);
    for (const file of [
      path.join(outside, "x.txt"),
      "../outside/x.txt",
      "/etc/hosts",
    ]) {
      const decision = await guard("Write", { file_path: file });
      assert.equal(decision.behavior, "deny", file);
    }
  }));

test("a symlink out of the worktree does not smuggle a write", () =>
  sandbox(async ({ root, outside }) => {
    await symlink(outside, path.join(root, "link"));
    const decision = await worktreeWriteGuard(root)("Write", {
      file_path: path.join(root, "link", "new.txt"),
    });
    assert.equal(decision.behavior, "deny");
  }));

test("a shell, and anything unlisted, is refused", () =>
  sandbox(async ({ root }) => {
    const guard = worktreeWriteGuard(root);
    for (const tool of ["Bash", "WebFetch", "Task"])
      assert.equal(
        (await guard(tool, { command: "git push" })).behavior,
        "deny",
      );
    assert.equal(
      (await guard("Read", { file_path: "/etc/hosts" })).behavior,
      "allow",
    );
  }));

test("Claude stays in plan mode unless a write scope is given", () => {
  const base = { provider: "claude", prompt: "x", cwd: "/tmp" };
  assert.equal(
    claudeSdkOptions({ ...base, readOnly: true }, "claude").permissionMode,
    "plan",
  );
  assert.equal(
    claudeSdkOptions({ ...base, readOnly: false }, "claude").permissionMode,
    "plan",
  );
  const writable = claudeSdkOptions(
    { ...base, readOnly: false, writeScope: "/tmp" },
    "claude",
  );
  assert.equal(writable.permissionMode, "default");
  assert.equal(typeof writable.canUseTool, "function");
  assert.deepEqual(writable.settingSources, []);
  assert.ok(!writable.tools.includes("Bash"));
});
