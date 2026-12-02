import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { draftWorkflow } from "@ocean/work/runs/workflow/draft.js";

// T-346 (Phase 4b, increment 5): create by talking. A draft is checked and previewed; it is
// saved only on approval, always switched off, and never over an existing workflow.

const DRAFT = [
  "---",
  "trigger: every 6h",
  "profile: helper",
  "enabled: true",
  "guard:",
  "  verify: test -s report.md",
  "  max_runs: 10",
  "  budget_tokens: 1000",
  "  no_progress: 3",
  "  escalate: inbox",
  "steps:",
  "  - id: tell",
  "    kind: notify",
  "    message: Hello",
  "    to: inbox",
  "---",
  "",
  "Notes.",
  "",
].join("\n");

const dirOf = () =>
  path.join(mkdtempSync(path.join(tmpdir(), "wf-draft-")), "w");

test("a draft is checked and previewed without saving", async () => {
  const dir = dirOf();
  const result = await draftWorkflow("nudge", DRAFT, { save: false }, dir);
  assert.equal(result.ok, true);
  assert.equal(result.saved, false);
  assert.equal(result.workflow.steps.length, 1);
  assert.ok(!existsSync(path.join(dir, "nudge.md")));
});

test("a bad draft is refused with its problems and nothing is written", async () => {
  const dir = dirOf();
  const noGuard = DRAFT.replace(/guard:[\s\S]*?(?=steps:)/, "");
  const result = await draftWorkflow("nudge", noGuard, { save: true }, dir);
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /guard/);
  assert.ok(!existsSync(path.join(dir, "nudge.md")));
  const badId = await draftWorkflow("../x", DRAFT, { save: true }, dir);
  assert.equal(badId.ok, false);
});

test("saving writes the file switched off, and never overwrites", async () => {
  const dir = dirOf();
  const saved = await draftWorkflow("nudge", DRAFT, { save: true }, dir);
  assert.equal(saved.ok, true);
  assert.equal(saved.saved, true);
  assert.equal(saved.workflow.enabled, false);
  const text = readFileSync(path.join(dir, "nudge.md"), "utf8");
  assert.match(text, /enabled: false/);
  assert.doesNotMatch(text, /enabled: true/);
  writeFileSync(path.join(dir, "nudge.md"), "mine");
  const again = await draftWorkflow("nudge", DRAFT, { save: true }, dir);
  assert.equal(again.ok, false);
  assert.match(again.problems[0], /already exists/);
  assert.equal(readFileSync(path.join(dir, "nudge.md"), "utf8"), "mine");
});

test("the CLI previews on stdin, saves only with --yes", () => {
  const root = mkdtempSync(path.join(tmpdir(), "wf-draft-cli-"));
  const main = fileURLToPath(new URL("../dist/main.js", import.meta.url));
  const run = (...args) =>
    spawnSync(process.execPath, [main, "workflows", ...args], {
      env: { ...process.env, OCEAN_ROOT: root },
      input: DRAFT,
      encoding: "utf8",
    });
  const file = path.join(root, "bridge", "workflows", "nudge.md");
  const preview = run("create", "nudge");
  assert.equal(preview.status, 0, preview.stderr);
  const shown = JSON.parse(preview.stdout);
  assert.equal(shown.saved, false);
  assert.equal(shown.preview.steps[0].id, "tell");
  assert.ok(!existsSync(file));
  const saved = run("create", "nudge", "--yes");
  assert.equal(saved.status, 0, saved.stderr);
  assert.equal(JSON.parse(saved.stdout).saved, true);
  assert.match(readFileSync(file, "utf8"), /enabled: false/);
  assert.equal(run("create", "nudge", "--yes").status, 1);
});
