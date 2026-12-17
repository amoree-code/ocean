import { openFailure } from "@ocean/services/health/failures.js";
import { isPaused } from "@ocean/work/runs/decision/pause.js";
import { loadAcceptedRules } from "@ocean/work/runs/decision/rules.js";
import { runAgent } from "@ocean/work/runs/run-agent.js";
import {
  type DispatchOutcome,
  dispatchDue,
  dispatchRetries,
  dispatchTrigger,
} from "@ocean/work/runs/workflow/dispatch.js";
import {
  runShellCommand,
  writeInboxNote,
  writeWorkflowEscalation,
  writeWorkflowOutput,
} from "@ocean/work/runs/workflow/effects.js";
import {
  type ExecuteDeps,
  retryWorkflowRun,
} from "@ocean/work/runs/workflow/execute.js";
import {
  matchWorkflows,
  type TriggerEvent,
} from "@ocean/work/runs/workflow/trigger.js";
import {
  loadWorkflows,
  type Workflow,
} from "@ocean/work/runs/workflow/workflow.js";
import { defaultAgentRuntime } from "../../composition/runtime.js";

// The real wiring of the workflow executor: the store, the agent runtime, a shell command, the
// inbox note, and the pause switch and learned rules for the decision check. Shared by the
// `ocean workflows` command, the trigger routes of the local API and the file watcher.

export async function withWorkflowDeps<T>(
  run: (deps: ExecuteDeps) => Promise<T>,
): Promise<T> {
  const store = await defaultAgentRuntime.openStore();
  try {
    return await run({
      store,
      cwd: process.cwd(),
      decideFor: (profile) => ({
        paused: isPaused(profile),
        rules: loadAcceptedRules(),
      }),
      effects: {
        agent: (request) => runAgent(request, defaultAgentRuntime),
        command: runShellCommand,
        notify: writeInboxNote,
        save: writeWorkflowOutput,
        escalate: writeWorkflowEscalation,
        openFailureRecord: async (input) => {
          await openFailure({
            id: `auto-${input.signature.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`,
            title: input.title,
            signature: input.signature,
            mechanism: input.mechanism,
          });
        },
      },
    });
  } finally {
    store.close();
  }
}

// Starts every enabled workflow the event matches. `matched` is known at once; `done` settles
// when they have all run, stopped or failed (an agent step can take minutes, so a web request
// answers with `matched` and does not wait for `done`).
export function fireTrigger(event: TriggerEvent): {
  matched: string[];
  done: Promise<DispatchOutcome[]>;
} {
  const entries = loadWorkflows();
  const matched = matchWorkflows(
    entries.flatMap((entry) => (entry.workflow ? [entry.workflow] : [])),
    event,
  ).map((workflow) => workflow.id);
  const done = matched.length
    ? withWorkflowDeps((deps) => dispatchTrigger(event, entries, deps))
    : Promise.resolve([]);
  return { matched, done };
}

// The clock trigger: starts every enabled `every <n><unit>` workflow that is due, and every
// retry whose backoff is over. Looks at the files first and opens the store only when there is
// something that could be due.
export async function fireDue(armedAt: number): Promise<DispatchOutcome[]> {
  const entries = loadWorkflows();
  const any = entries.some(
    (entry) =>
      entry.workflow?.enabled &&
      (entry.workflow.trigger.kind === "interval" ||
        entry.workflow.onFail === "retry"),
  );
  if (!any) return [];
  return withWorkflowDeps(async (deps) => {
    const started = await dispatchDue(entries, deps, armedAt);
    await dispatchRetries(entries, deps);
    return started;
  });
}

// Runs a failed or cancelled workflow run again in the background (see `retryBlock`).
export function retryInBackground(workflow: Workflow, runId: string): void {
  withWorkflowDeps((deps) => retryWorkflowRun(workflow, runId, deps)).catch(
    (error) =>
      console.error(
        `workflow retry failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
  );
}
