import { isPaused } from "@ocean/work/runs/decision/pause.js";
import { loadAcceptedRules } from "@ocean/work/runs/decision/rules.js";
import { planWorkflow } from "@ocean/work/runs/workflow/plan.js";
import {
  loadWorkflow,
  loadWorkflows,
} from "@ocean/work/runs/workflow/workflow.js";

// `ocean workflows list|test <id>` (T-346, increment 2). Both are read-only. `test` is a dry
// run: it parses the file and shows what each step would do and which way the decision check
// would send it, and executes nothing.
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
                  entry.workflow.trigger.kind === "interval"
                    ? entry.workflow.trigger.text
                    : "manual",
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
  console.error("Usage: ocean workflows list|test <id>");
  process.exitCode = 1;
}
