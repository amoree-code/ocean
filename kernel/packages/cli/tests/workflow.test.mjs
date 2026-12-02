import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { planWorkflow } from "@ocean/work/runs/workflow/plan.js";
import {
  loadWorkflows,
  parseWorkflow,
} from "@ocean/work/runs/workflow/workflow.js";

// T-346 (Phase 4b, increment 2): the workflow file format and the dry run.

const GUARD = [
  "guard:",
  "  verify: test -s report.md",
  "  max_runs: 30",
  "  budget_tokens: 1500000",
  "  no_progress: 14",
  "  escalate: inbox",
];

function file(front, body = "Notes here.") {
  return `---\n${front.join("\n")}\n---\n\n${body}\n`;
}

const FULL = file([
  "trigger: every 24h",
  "profile: researcher",
  "on_fail: retry",
  "retries: 3",
  ...GUARD,
  "steps:",
  "  - id: watch",
  "    kind: agent",
  "    prompt: Run the watcher and write the report.",
  "  - id: tidy",
  "    kind: command",
  "    run: rm -f /tmp/watch.lock",
  "    reversible: true",
  "  - id: ok",
  "    kind: approval",
  "    ask: Send the report?",
  "  - id: tell",
  "    kind: notify",
  '    message: "Report: ready"',
]);

test("parses a full workflow: trigger, guard, on_fail and every step kind", () => {
  const entry = parseWorkflow("scholarship-watch", FULL);
  assert.deepEqual(entry.problems, []);
  const wf = entry.workflow;
  assert.deepEqual(wf.trigger, {
    kind: "interval",
    intervalMs: 86_400_000,
    text: "every 24h",
  });
  assert.equal(wf.profile, "researcher");
  assert.equal(wf.onFail, "retry");
  assert.equal(wf.retries, 3);
  assert.equal(wf.guard.maxRuns, 30);
  assert.equal(wf.notes, "Notes here.");
  assert.deepEqual(
    wf.steps.map((step) => [step.id, step.kind]),
    [
      ["watch", "agent"],
      ["tidy", "command"],
      ["ok", "approval"],
      ["tell", "notify"],
    ],
  );
  assert.equal(wf.steps[1].reversible, true);
  assert.equal(wf.steps[3].message, "Report: ready");
  assert.equal(wf.steps[3].to, "inbox");
});

test("a manual workflow needs no guard; a triggered one must declare it", () => {
  const steps = ["steps:", "  - id: a", "    kind: agent", "    prompt: do it"];
  const manual = parseWorkflow(
    "m",
    file(["trigger: manual", "profile: p", ...steps]),
  );
  assert.deepEqual(manual.problems, []);
  assert.equal(manual.workflow.guard, null);
  const timed = parseWorkflow(
    "t",
    file(["trigger: every 1h", "profile: p", ...steps]),
  );
  assert.equal(timed.workflow, null);
  assert.match(timed.problems.join(), /must declare its guard/);
});

test("problems are listed, not thrown: unknown keys, bad kinds, duplicate ids, bad triggers", () => {
  const entry = parseWorkflow(
    "bad",
    file([
      "trigger: on webhook",
      "profile: p",
      "colour: red",
      "steps:",
      "  - id: a",
      "    kind: agent",
      "    prompt: x",
      "    run: nope",
      "  - id: a",
      "    kind: teleport",
    ]),
  );
  assert.equal(entry.workflow, null);
  const text = entry.problems.join("\n");
  assert.match(text, /trigger: "on webhook" is not one of: manual, every/);
  assert.match(text, /unknown key "colour"/);
  assert.match(text, /unknown key "run" for a agent step/);
  assert.match(text, /kind must be one of/);
});

test("a file without frontmatter, a bad id, or tabs is refused with a reason", () => {
  assert.match(parseWorkflow("x", "no frontmatter").problems[0], /frontmatter/);
  assert.match(parseWorkflow("Bad Id", FULL).problems[0], /lowercase/);
  assert.match(
    parseWorkflow("x", "---\ntrigger:\tmanual\n---\n").problems[0],
    /tabs/,
  );
});

test("loadWorkflows reads every .md by file name, broken ones included, other files ignored", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "wf-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "good.md"), FULL);
  writeFileSync(path.join(dir, "broken.md"), "nope");
  writeFileSync(path.join(dir, "readme.txt"), "ignored");
  const entries = loadWorkflows(dir);
  assert.deepEqual(
    entries.map((entry) => [entry.id, entry.workflow !== null]),
    [
      ["broken", false],
      ["good", true],
    ],
  );
  assert.deepEqual(loadWorkflows(path.join(dir, "missing")), []);
});

test("planWorkflow sends each step through the decision check and stops at the first wait", () => {
  const wf = parseWorkflow("w", FULL).workflow;
  const plan = planWorkflow(wf);
  assert.deepEqual(
    plan.steps.map((step) => [step.id, step.route, step.reasons]),
    [
      ["watch", "auto", []],
      ["tidy", "auto", []],
      ["ok", "approval", []],
      ["tell", "auto", []],
    ],
  );
  assert.equal(plan.waitsAt, "ok");
  assert.equal(plan.trigger, "every 24h");
});

test("an irreversible command, money, an outside recipient and low confidence all queue", () => {
  const wf = parseWorkflow(
    "w",
    file([
      "trigger: manual",
      "profile: p",
      "steps:",
      "  - id: rm",
      "    kind: command",
      "    run: rm -rf build",
      "  - id: pay",
      "    kind: command",
      "    run: pay.sh",
      "    reversible: true",
      "    money: true",
      "  - id: mail",
      "    kind: notify",
      "    message: hi",
      "    to: a-customer",
      "  - id: guess",
      "    kind: agent",
      "    prompt: maybe",
      "    confidence: 0.4",
    ]),
  ).workflow;
  const plan = planWorkflow(wf);
  assert.deepEqual(
    plan.steps.map((step) => [step.id, step.reasons]),
    [
      ["rm", ["irreversible"]],
      ["pay", ["money"]],
      ["mail", ["new-recipient"]],
      ["guess", ["low-confidence"]],
    ],
  );
  assert.equal(plan.waitsAt, "rm");
});

test("a pause queues every step; an accepted rule waives low confidence only", () => {
  const wf = parseWorkflow(
    "w",
    file([
      "trigger: manual",
      "profile: p",
      "steps:",
      "  - id: guess",
      "    kind: agent",
      "    prompt: maybe",
      "    confidence: 0.4",
    ]),
  ).workflow;
  const rule = {
    id: "p-provider-invoke",
    profile: "p",
    op: "provider.invoke",
    waives: "low-confidence",
  };
  assert.equal(planWorkflow(wf, { rules: [rule] }).steps[0].route, "auto");
  const paused = planWorkflow(wf, { paused: true, rules: [rule] });
  assert.equal(paused.paused, true);
  assert.deepEqual(paused.steps[0].reasons, ["paused"]);
});

test("planWorkflow is pure: it touches no store, file or process", () => {
  const wf = parseWorkflow("w", FULL).workflow;
  const frozen = JSON.stringify(wf);
  planWorkflow(wf);
  assert.equal(JSON.stringify(wf), frozen);
  assert.equal(planWorkflow.length <= 2, true);
});

// The CLI end to end, against a throwaway Ocean root: `workflows test` plans a workflow whose
// command would leave a marker file, and the marker must not exist afterwards.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const MAIN = fileURLToPath(new URL("../dist/main.js", import.meta.url));

function ocean(root, ...args) {
  return spawnSync(process.execPath, [MAIN, ...args], {
    env: { ...process.env, OCEAN_ROOT: root },
    encoding: "utf8",
  });
}

test("ocean workflows test executes nothing and still shows the route", () => {
  const root = mkdtempSync(path.join(tmpdir(), "wf-cli-"));
  const marker = path.join(root, "ran.txt");
  mkdirSync(path.join(root, "bridge", "workflows"), { recursive: true });
  writeFileSync(
    path.join(root, "bridge", "workflows", "dry.md"),
    file([
      "trigger: manual",
      "profile: p",
      "steps:",
      "  - id: touch",
      "    kind: command",
      `    run: touch ${marker}`,
      "  - id: ok",
      "    kind: approval",
      "    ask: Go on?",
    ]),
  );
  const listed = ocean(root, "workflows", "list");
  assert.equal(listed.status, 0, listed.stderr);
  assert.deepEqual(JSON.parse(listed.stdout), [
    { id: "dry", trigger: "manual", profile: "p", enabled: true, steps: 2 },
  ]);
  const tested = ocean(root, "workflows", "test", "dry");
  assert.equal(tested.status, 0, tested.stderr);
  const plan = JSON.parse(tested.stdout);
  assert.deepEqual(
    plan.steps.map((step) => [step.id, step.route, step.reasons]),
    [
      ["touch", "queue", ["irreversible"]],
      ["ok", "approval", []],
    ],
  );
  assert.equal(plan.waitsAt, "touch");
  assert.equal(existsSync(marker), false, "the command must not have run");
  assert.equal(
    existsSync(path.join(root, "bridge", "sessions")),
    false,
    "no session or run record is created",
  );
  assert.deepEqual(readdirSync(root).sort(), ["bridge"]);
});

test("ocean workflows test reports a broken file and an unknown id with exit 1", () => {
  const root = mkdtempSync(path.join(tmpdir(), "wf-cli-"));
  mkdirSync(path.join(root, "bridge", "workflows"), { recursive: true });
  writeFileSync(path.join(root, "bridge", "workflows", "bad.md"), "nope");
  const bad = ocean(root, "workflows", "test", "bad");
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /frontmatter/);
  const missing = ocean(root, "workflows", "test", "ghost");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /No such workflow/);
});
