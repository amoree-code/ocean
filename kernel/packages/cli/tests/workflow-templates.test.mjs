import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { planWorkflow } from "@ocean/work/runs/workflow/plan.js";
import {
  installTemplate,
  templateIds,
  WORKFLOW_TEMPLATES,
} from "@ocean/work/runs/workflow/templates.js";
import { parseWorkflow } from "@ocean/work/runs/workflow/workflow.js";

// T-346 (Phase 4b, increment 4): the starter workflows parse, install switched off, never
// overwrite, and reach the decision check like any other workflow.

test("every template parses clean, is switched off and declares its guard", () => {
  assert.deepEqual(templateIds(), [
    "morning-brief",
    "pr-merge-sync",
    "failure-triage",
    "weekly-review",
  ]);
  for (const id of templateIds()) {
    const entry = parseWorkflow(id, WORKFLOW_TEMPLATES[id].content);
    assert.deepEqual(entry.problems, [], id);
    assert.equal(entry.workflow.enabled, false, id);
    assert.ok(entry.workflow.guard, id);
    assert.ok(WORKFLOW_TEMPLATES[id].summary, id);
  }
});

test("the triggers are the ones the library promises", () => {
  const trigger = (id) =>
    parseWorkflow(id, WORKFLOW_TEMPLATES[id].content).workflow.trigger;
  assert.equal(trigger("morning-brief").intervalMs, 86_400_000);
  assert.equal(trigger("weekly-review").intervalMs, 7 * 86_400_000);
  assert.deepEqual(
    [trigger("pr-merge-sync").kind, trigger("pr-merge-sync").name],
    ["event", "pr-merged"],
  );
  assert.deepEqual(
    [trigger("failure-triage").kind, trigger("failure-triage").name],
    ["event", "failure"],
  );
});

test("failure-triage stops at the owner's approval before it finishes", () => {
  const { workflow } = parseWorkflow(
    "failure-triage",
    WORKFLOW_TEMPLATES["failure-triage"].content,
  );
  assert.deepEqual(
    workflow.steps.map((step) => step.kind),
    ["agent", "approval", "notify"],
  );
  const plan = planWorkflow(workflow, { paused: false, rules: [] });
  assert.ok(JSON.stringify(plan).includes("approval"));
});

test("installTemplate writes the file once, under any id, and never overwrites", async () => {
  const dir = path.join(
    mkdtempSync(path.join(tmpdir(), "wf-tpl-")),
    "workflows",
  );
  assert.equal(
    await installTemplate("morning-brief", "morning-brief", dir),
    "installed",
  );
  const file = path.join(dir, "morning-brief.md");
  assert.equal(
    readFileSync(file, "utf8"),
    WORKFLOW_TEMPLATES["morning-brief"].content,
  );
  writeFileSync(file, "mine");
  assert.equal(
    await installTemplate("morning-brief", "morning-brief", dir),
    "exists",
  );
  assert.equal(readFileSync(file, "utf8"), "mine");
  assert.equal(
    await installTemplate("weekly-review", "review-2", dir),
    "installed",
  );
  assert.ok(existsSync(path.join(dir, "review-2.md")));
  assert.equal(await installTemplate("nope", "x", dir), "unknown-template");
  assert.equal(
    await installTemplate("__proto__", "x", dir),
    "unknown-template",
  );
  assert.equal(
    await installTemplate("weekly-review", "../escape", dir),
    "bad-id",
  );
  assert.ok(!existsSync(path.join(dir, "..", "escape.md")));
});

test("the CLI lists templates and installs one into the workflows folder", () => {
  const root = mkdtempSync(path.join(tmpdir(), "wf-tpl-cli-"));
  mkdirSync(path.join(root, "bridge"), { recursive: true });
  const bin = fileURLToPath(new URL("../dist/main.js", import.meta.url));
  const run = (...args) =>
    spawnSync(process.execPath, [bin, "workflows", ...args], {
      env: { ...process.env, OCEAN_ROOT: root },
      encoding: "utf8",
    });
  const listed = JSON.parse(run("templates").stdout);
  assert.equal(listed.length, 4);
  const installed = run("install", "weekly-review");
  assert.equal(installed.status, 0, installed.stderr);
  assert.ok(
    existsSync(path.join(root, "bridge", "workflows", "weekly-review.md")),
  );
  const again = run("install", "weekly-review");
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already exists/);
  const entries = JSON.parse(run("list").stdout);
  assert.deepEqual(
    entries.map((e) => [e.id, e.enabled]),
    [["weekly-review", false]],
  );
});
