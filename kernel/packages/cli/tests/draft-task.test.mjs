import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { findReadyTask } from "@ocean/work/tasks/dispatch-task.js";
import { draftTask, parseDraft } from "@ocean/work/tasks/draft-task.js";

// Slice 4: one sentence in, a task out, and nothing runs until the owner says go.

async function withWorkspace(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-draft-"));
  const previous = process.env.OCEAN_ROOT;
  process.env.OCEAN_ROOT = root;
  await mkdir(path.join(root, "04-projects", "demo", "tasks"), {
    recursive: true,
  });
  try {
    await run(path.join(root, "04-projects", "demo", "tasks"));
  } finally {
    if (previous === undefined) delete process.env.OCEAN_ROOT;
    else process.env.OCEAN_ROOT = previous;
  }
}

const reply = `TITLE: Show the token spend on the dispatch preview
OBJECTIVE: The owner approves a dispatch without seeing what it cost.
DONE:
- The approval preview prints the spend line
- A test covers the preview`;

const ask = (text, ok = true) => {
  const prompts = [];
  return {
    prompts,
    ask: async (prompt) => {
      prompts.push(prompt);
      return { ok, text };
    },
  };
};

test("a reply in the asked shape becomes a task with its own definition of done", () =>
  withWorkspace(async (tasks) => {
    const agent = ask(reply);
    const result = await draftTask({
      project: "demo",
      sentence: "show the spend when I approve",
      openTasks: ["T-1: something else"],
      ask: agent.ask,
    });
    assert.equal(result.drafted, true);
    const source = await readFile(result.file, "utf8");
    assert.match(
      source,
      /title: "Show the token spend on the dispatch preview"/,
    );
    assert.match(source, /- \[ \] The approval preview prints the spend line/);
    assert.match(source, /- \[ \] A test covers the preview/);
    assert.match(agent.prompts[0], /show the spend when I approve/);
    assert.match(agent.prompts[0], /T-1: something else/);
    // Drafted is not started: no assignee, nothing ready to dispatch.
    assert.doesNotMatch(source, /dispatch:|assignee:/);
    assert.equal(await findReadyTask(tasks), null);
  }));

test("go marks the task ready for the developer, and only go does", () =>
  withWorkspace(async (tasks) => {
    const result = await draftTask({
      project: "demo",
      sentence: "show the spend",
      openTasks: [],
      ask: ask(reply).ask,
      go: true,
    });
    assert.equal(result.ready, true);
    const ready = await findReadyTask(tasks);
    assert.equal(ready?.id, result.id);
    assert.equal(ready?.assignee, "developer");
  }));

test("a rambling reply, a failed run, or an empty request makes no task", () =>
  withWorkspace(async (tasks) => {
    for (const [text, ok, sentence, reason] of [
      [
        "Sure! I would suggest we start by...",
        true,
        "x",
        /not in the asked shape/,
      ],
      [reply, false, "x", /did not answer/],
      [reply, true, "  ", /empty/],
      [
        "TITLE: t\nOBJECTIVE: o\nDONE:\nnothing listed",
        true,
        "x",
        /not in the asked shape/,
      ],
    ]) {
      const result = await draftTask({
        project: "demo",
        sentence,
        openTasks: [],
        ask: ask(text, ok).ask,
        go: true,
      });
      assert.equal(result.drafted, false);
      assert.match(result.reason, reason);
    }
    assert.equal(await findReadyTask(tasks), null);
  }));

test("a request an open task already covers is not drafted twice", () =>
  withWorkspace(async () => {
    const result = await draftTask({
      project: "demo",
      sentence: "show the spend",
      openTasks: ["T-7: show the spend"],
      ask: ask("DUPLICATE: T-7").ask,
    });
    assert.deepEqual(result, {
      drafted: false,
      reason: "T-7 already covers this",
    });
  }));

test("the reply is parsed: five checks at most, a long title refused", () => {
  const many = `TITLE: t\nOBJECTIVE: o\nDONE:\n${Array.from({ length: 8 }, (_, i) => `- c${i}`).join("\n")}`;
  assert.equal(parseDraft(many).done.length, 5);
  assert.equal(
    parseDraft(`TITLE: ${"x".repeat(201)}\nOBJECTIVE: o\nDONE:\n- a`),
    null,
  );
});
