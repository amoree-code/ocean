import { readFileSync } from "node:fs";
import { isPaused } from "@ocean/work/runs/decision/pause.js";
import { loadAcceptedRules } from "@ocean/work/runs/decision/rules.js";
import { draftWorkflow } from "@ocean/work/runs/workflow/draft.js";
import {
  approveWorkflowRun,
  cancelRun,
  executeWorkflow,
  retryWorkflowRun,
} from "@ocean/work/runs/workflow/execute.js";
import { planWorkflow } from "@ocean/work/runs/workflow/plan.js";
import {
  installTemplate,
  WORKFLOW_TEMPLATES,
} from "@ocean/work/runs/workflow/templates.js";
import {
  loadWorkflow,
  loadWorkflows,
  setWorkflowEnabled,
} from "@ocean/work/runs/workflow/workflow.js";
import { defaultAgentRuntime } from "../../../composition/runtime.js";
import { fireTrigger, withWorkflowDeps } from "../workflows-runtime.js";

// `ocean workflows list|test <id>|run <id>|approve <id> <run>|retry <id> <run>|fire <event> [json]|cancel <run>|enable <id>|disable <id>|templates|install <template> [id]|create <id> [--yes]` (T-346).
// `list` and `test` are read-only. `test` is a dry run: it parses the file and shows what each
// step would do and which way the decision check would send it, and executes nothing. `run`
// executes; every step goes through the Phase 4 decision check first.
export async function commandWorkflows(): Promise<void> {
  const action = process.argv[3] ?? "list";
  if (action === "list") {
    console.log(
      JSON.stringify(
        loadWorkflows().map((entry) =>
          entry.workflow
            ? {
                id: entry.id,
                trigger:
                  entry.workflow.trigger.kind === "manual"
                    ? "manual"
                    : entry.workflow.trigger.text,
                profile: entry.workflow.profile,
                enabled: entry.workflow.enabled,
                steps: entry.workflow.steps.length,
              }
            : { id: entry.id, problems: entry.problems },
        ),
        null,
        2,
      ),
    );
    return;
  }
  if (action === "test") {
    const id = process.argv[4];
    if (!id) {
      console.error("Usage: ocean workflows test <id>");
      process.exitCode = 1;
      return;
    }
    const entry = loadWorkflow(id);
    if (!entry) {
      console.error(`No such workflow: ${id}`);
      process.exitCode = 1;
      return;
    }
    if (!entry.workflow) {
      console.error(JSON.stringify({ id, problems: entry.problems }, null, 2));
      process.exitCode = 1;
      return;
    }
    console.log(
      JSON.stringify(
        planWorkflow(entry.workflow, {
          paused: isPaused(entry.workflow.profile),
          rules: loadAcceptedRules(),
        }),
        null,
        2,
      ),
    );
    return;
  }
  if (action === "run" || action === "approve" || action === "retry") {
    const id = process.argv[4];
    const runId = process.argv[5];
    if (!id || (action !== "run" && !runId)) {
      console.error(
        action === "run"
          ? "Usage: ocean workflows run <id>"
          : `Usage: ocean workflows ${action} <id> <run-id>`,
      );
      process.exitCode = 1;
      return;
    }
    const entry = loadWorkflow(id);
    if (!entry?.workflow) {
      console.error(
        entry
          ? JSON.stringify({ id, problems: entry.problems }, null, 2)
          : `No such workflow: ${id}`,
      );
      process.exitCode = 1;
      return;
    }
    const workflow = entry.workflow;
    try {
      const run = await withWorkflowDeps((deps) =>
        action === "run"
          ? executeWorkflow(workflow, deps)
          : action === "approve"
            ? approveWorkflowRun(workflow, runId as string, deps)
            : retryWorkflowRun(workflow, runId as string, deps),
      );
      console.log(JSON.stringify(run, null, 2));
      if (run.state === "failed") process.exitCode = 1;
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
    return;
  }
  if (action === "fire") {
    const name = process.argv[4];
    if (!name) {
      console.error("Usage: ocean workflows fire <event-name> [json-payload]");
      process.exitCode = 1;
      return;
    }
    let payload: unknown;
    try {
      payload = process.argv[5] ? JSON.parse(process.argv[5]) : undefined;
    } catch {
      console.error("The payload must be valid JSON");
      process.exitCode = 1;
      return;
    }
    const { matched, done } = fireTrigger({
      kind: "event",
      names: [name],
      payload,
    });
    const outcomes = await done;
    console.log(
      JSON.stringify({ event: name, matched, runs: outcomes }, null, 2),
    );
    return;
  }
  if (action === "cancel") {
    const runId = process.argv[4];
    if (!runId) {
      console.error("Usage: ocean workflows cancel <run-id>");
      process.exitCode = 1;
      return;
    }
    const store = await defaultAgentRuntime.openStore();
    try {
      console.log(JSON.stringify(cancelRun(store, runId), null, 2));
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    } finally {
      store.close();
    }
    return;
  }
  if (action === "enable" || action === "disable") {
    const id = process.argv[4];
    if (!id) {
      console.error(`Usage: ocean workflows ${action} <id>`);
      process.exitCode = 1;
      return;
    }
    try {
      if (!(await setWorkflowEnabled(id, action === "enable"))) {
        console.error(`No such workflow: ${id}`);
        process.exitCode = 1;
        return;
      }
      console.log(JSON.stringify({ id, enabled: action === "enable" }));
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
    return;
  }
  if (action === "templates") {
    console.log(
      JSON.stringify(
        Object.entries(WORKFLOW_TEMPLATES).map(([id, found]) => ({
          id,
          summary: found.summary,
        })),
        null,
        2,
      ),
    );
    return;
  }
  if (action === "install") {
    const template = process.argv[4];
    const id = process.argv[5] ?? template;
    if (!template) {
      console.error("Usage: ocean workflows install <template> [id]");
      process.exitCode = 1;
      return;
    }
    const result = await installTemplate(template, id);
    if (result !== "installed") {
      console.error(
        {
          exists: `A workflow named ${id} already exists; nothing was changed`,
          "unknown-template": `No such template: ${template} (see ocean workflows templates)`,
          "bad-id": `Not a valid workflow id: ${id}`,
        }[result],
      );
      process.exitCode = 1;
      return;
    }
    console.log(
      JSON.stringify({ id, template, installed: true, enabled: false }),
    );
    return;
  }
  if (action === "create") {
    const id = process.argv[4];
    if (!id || id.startsWith("--")) {
      console.error(
        "Usage: ocean workflows create <id> [--yes]  (the workflow file on stdin)",
      );
      process.exitCode = 1;
      return;
    }
    const save = process.argv.includes("--yes");
    const result = await draftWorkflow(id, readFileSync(0, "utf8"), { save });
    if (!result.ok) {
      console.error(JSON.stringify({ id, problems: result.problems }, null, 2));
      process.exitCode = 1;
      return;
    }
    console.log(
      JSON.stringify(
        {
          id,
          saved: result.saved,
          enabled: false,
          preview: planWorkflow(result.workflow, {
            paused: isPaused(result.workflow.profile),
            rules: loadAcceptedRules(),
          }),
          next: result.saved
            ? `ocean workflows enable ${id}`
            : "Nothing was saved. Run again with --yes to save it (switched off).",
        },
        null,
        2,
      ),
    );
    return;
  }
  console.error(
    "Usage: ocean workflows list|test <id>|run <id>|approve <id> <run-id>|retry <id> <run-id>|fire <event> [json]|cancel <run-id>|enable <id>|disable <id>|templates|install <template> [id]|create <id> [--yes]",
  );
  process.exitCode = 1;
}
