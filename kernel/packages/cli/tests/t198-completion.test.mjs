import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { classifyIntent } from "@ocean/context/intent-router.js";
import { PERSONAL_DIR, PROJECTS_DIR } from "@ocean/core/shared/paths.js";
import { projectConfirmationQuestion } from "@ocean/core/shared/project-resolution.js";
import { runOperation } from "@ocean/work/runs/operations/record-operations.js";
import {
  createGrant,
  guardedRunOperation,
} from "@ocean/work/runs/operations/write-guard.js";

const BUDGET = {
  maxFiles: 10,
  maxBytes: 50_000,
  maxChars: 5_000,
  maxOperationCost: 5,
};

test("unbound and ambiguous project resolution each produce one focused confirmation question", () => {
  assert.match(
    projectConfirmationQuestion({
      status: "unbound",
      cwd: "/tmp",
      gitRoot: null,
      confidence: "none",
    }),
    /which Ocean project/i,
  );
  assert.match(
    projectConfirmationQuestion({
      status: "ambiguous",
      cwd: "/tmp",
      candidates: [],
      confidence: "low",
    }),
    /specify the project name or binding path/i,
  );
  assert.equal(
    projectConfirmationQuestion({
      status: "bound",
      projectId: "ocean",
      name: "Ocean",
      path: "/tmp/ocean",
      matchedOn: "ocean-root",
      confidence: "high",
    }),
    null,
  );
});

test("ocean operate routes deterministic natural-language reads through the Ocean operation layer", () => {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "ocean-t198-cli-")),
  );
  fs.mkdirSync(path.join(root, PROJECTS_DIR, "ocean", "tasks", "T-198"), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(root, PROJECTS_DIR, "ocean", "tasks", "T-198", "task.md"),
    "---\nid: T-198\ntitle: Test task\nstate: active\nproject: ocean\ngoal: test\npriority: level_2\nupdated_at: 2026-09-16\n---\n",
  );
  const result = spawnSync(
    process.execPath,
    [path.resolve("dist/main.js"), "operate", "show", "T-198"],
    { cwd: root, env: { ...process.env, OCEAN_ROOT: root }, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.classification.intent, "task-lookup");
  assert.equal(output.operation, "task.get");
  assert.equal(output.ok, true);
  assert.equal(output.records[0].provenance, "task");
});

test("ocean operate runs a write through the decision engine; a failed write is logged as failed", () => {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "ocean-t198-write-")),
  );
  const run = () =>
    spawnSync(
      process.execPath,
      [path.resolve("dist/main.js"), "operate", "save", "this"],
      {
        cwd: root,
        env: { ...process.env, OCEAN_ROOT: root },
        encoding: "utf8",
      },
    );
  const result = run();
  assert.equal(result.status, 2, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.operation, "memory.write");
  assert.equal(output.ok, false);
  // The engine granted the write (high confidence, reversible); the operation itself refused it.
  assert.equal(output.decision.allowed, true);
  assert.match(output.reason, /record slug is missing/i);
});

test("corrections are additive evidence and never overwrite the original record", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-correction-"));
  await mkdir(path.join(root, PERSONAL_DIR), { recursive: true });
  const original = path.join(root, PERSONAL_DIR, "original.md");
  await writeFile(original, "---\nname: original\n---\noriginal evidence\n");
  const target = path.join(root, PERSONAL_DIR, "correction.md");
  const previous = process.env.OCEAN_ROOT;
  process.env.OCEAN_ROOT = root;
  try {
    const scope = {
      action: "memory.write",
      target,
      identifier: "correction",
      projectId: "ocean",
    };
    const grant = createGrant("session-correction", scope);
    const result = await guardedRunOperation(
      {
        sessionId: "session-correction",
        classification: classifyIntent("remember this"),
        scope,
        budget: BUDGET,
        grant,
      },
      (approval) =>
        runOperation("memory.write", classifyIntent("remember this"), BUDGET, {
          cwd: root,
          slug: "correction",
          content: "corrected evidence",
          correctionOf: "original",
          provenance: "fact",
          approval,
        }),
    );
    assert.equal(result.decision.allowed, true);
    assert.equal(result.result.ok, true);
    assert.match(await readFile(target, "utf8"), /correction_of: original/);
    assert.equal(
      await readFile(original, "utf8"),
      "---\nname: original\n---\noriginal evidence\n",
    );
  } finally {
    if (previous === undefined) delete process.env.OCEAN_ROOT;
    else process.env.OCEAN_ROOT = previous;
  }
});
