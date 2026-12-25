import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const script = path.resolve("scripts/validate-tasks.mjs");
const task = (id, state = "active") =>
  `---\nid: ${id}\ntitle: t\nstate: ${state}\nproject: ocean\nopened: 2026-10-07\nupdated: 2026-10-07\nartifacts: []\n---\n\n## Objective\n\n## Definition of done\n\n## Next action\n\n## Verification\n\n## Blockers\n\n## Log\n`;

// The script runs from the kernel checkout and finds the workspace tasks one level up.
function validate(taskDirs, state) {
  const root = mkdtempSync(path.join(os.tmpdir(), "ocean-validate-tasks-"));
  try {
    const kernel = path.join(root, "kernel");
    mkdirSync(kernel);
    for (const [dir, ids] of Object.entries(taskDirs))
      for (const id of ids) {
        mkdirSync(path.join(root, dir, id), { recursive: true });
        writeFileSync(path.join(root, dir, id, "task.md"), task(id, state));
      }
    return execFileSync(process.execPath, [script], {
      cwd: kernel,
      encoding: "utf8",
    }).trim();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("validate-tasks skips cleanly when there is no private workspace", () => {
  assert.equal(
    validate({}),
    "No private task workspace found; skipped task validation",
  );
});

test("validate-tasks prefers the flat layout over brain/ once the records have moved", () => {
  assert.equal(
    validate({
      "04-projects/ocean/tasks": ["T-1", "T-2", "T-3"],
      "brain/04-projects/ocean/tasks": ["T-1"],
    }),
    "Validated 3 live and 0 archived tasks",
  );
});

// Runs the validator on one task whose `artifacts` frontmatter is replaced by `artifacts`
// (null drops the field). Returns { ok, output }.
function validateArtifacts(artifacts) {
  const root = mkdtempSync(path.join(os.tmpdir(), "ocean-validate-tasks-"));
  try {
    mkdirSync(path.join(root, "kernel"));
    const dir = path.join(root, "04-projects/ocean/tasks/T-1");
    mkdirSync(dir, { recursive: true });
    const source = task("T-1").replace(
      "artifacts: []\n",
      artifacts === null ? "" : artifacts,
    );
    writeFileSync(path.join(dir, "task.md"), source);
    try {
      const output = execFileSync(process.execPath, [script], {
        cwd: path.join(root, "kernel"),
        encoding: "utf8",
      }).trim();
      return { ok: true, output };
    } catch (error) {
      return { ok: false, output: String(error.stderr) };
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("validate-tasks accepts a non-empty block list under artifacts", () => {
  const result = validateArtifacts(
    "artifacts:\n  - docs/plan.md\n  - https://example.com/pull/1\n",
  );
  assert.equal(result.ok, true);
  assert.equal(result.output, "Validated 1 live and 0 archived tasks");
});

test("validate-tasks still rejects an empty or missing artifacts", () => {
  for (const artifacts of ["artifacts:\n", null]) {
    const result = validateArtifacts(artifacts);
    assert.equal(result.ok, false);
    assert.match(result.output, /missing artifacts/);
  }
});

test("validate-tasks accepts inline artifacts lists as before", () => {
  for (const artifacts of ["artifacts: []\n", "artifacts: [a, b]\n"])
    assert.equal(validateArtifacts(artifacts).ok, true);
});

test("validate-tasks accepts the in-qa state and still rejects an unknown one", () => {
  assert.equal(
    validate({ "04-projects/ocean/tasks": ["T-1"] }, "in-qa"),
    "Validated 1 live and 0 archived tasks",
  );
  assert.throws(() =>
    validate({ "04-projects/ocean/tasks": ["T-1"] }, "qa-ish"),
  );
});
