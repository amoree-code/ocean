import { listRuns, type Run, TERMINAL_STATES } from "../run-ledger.js";
import {
  type ExecuteDeps,
  executeWorkflow,
  retryWorkflowRun,
  type StartOptions,
  skipWorkflow,
} from "./execute.js";
import { dueRetries } from "./failure.js";
import { dueIntervals, matchWorkflows, type TriggerEvent } from "./trigger.js";
import type { Workflow, WorkflowEntry } from "./workflow.js";

// T-346 increment 3: a trigger event arrives, the matching workflows start. Two rules keep an
// automatic start from running away, and a refusal is recorded as a `skipped` run so it shows
// in `/runs`:
//   - one open run per workflow: while a run of it is running or waiting for you, a new event
//     does not start another;
//   - the guard's max_runs is a daily ceiling for a triggered workflow (runs started in the
//     last 24 hours), so a loop of events that feed each other stops by itself.

const DAY_MS = 86_400_000;

export type DispatchOutcome = {
  workflowId: string;
  run: Run;
  skipped: boolean;
};

// Starts one workflow unless a rule above refuses it, in which case the refusal is the run.
async function startOne(
  workflow: Workflow,
  deps: ExecuteDeps,
  context: StartOptions["context"],
  now: number,
): Promise<DispatchOutcome> {
  const mine = listRuns(deps.store).filter(
    (run) => run.workflowId === workflow.id,
  );
  const open = mine.find((run) => !TERMINAL_STATES.includes(run.state));
  const recent = mine.filter(
    (run) =>
      run.state !== "skipped" && Date.parse(run.startedAt) > now - DAY_MS,
  );
  const options = { context };
  const refusal = open
    ? `a run of this workflow is still ${open.state} (${open.runId})`
    : workflow.guard && recent.length >= workflow.guard.maxRuns
      ? `guard: max_runs ${workflow.guard.maxRuns} reached in the last 24h`
      : null;
  const run = refusal
    ? skipWorkflow(workflow, deps, refusal, options)
    : await executeWorkflow(workflow, deps, options);
  return { workflowId: workflow.id, run, skipped: refusal !== null };
}

export async function dispatchTrigger(
  event: TriggerEvent,
  workflows: WorkflowEntry[],
  deps: ExecuteDeps,
  now = Date.now(),
): Promise<DispatchOutcome[]> {
  const matched = matchWorkflows(
    workflows.flatMap((entry) => (entry.workflow ? [entry.workflow] : [])),
    event,
  );
  const outcomes: DispatchOutcome[] = [];
  for (const workflow of matched)
    outcomes.push(
      await startOne(
        workflow,
        deps,
        { trigger: workflow.trigger, payload: event.payload },
        now,
      ),
    );
  return outcomes;
}

// The clock trigger: every enabled `every <n><unit>` workflow that is due starts, under the
// same two rules. Nothing started it, so an agent step gets no trigger data.
export async function dispatchDue(
  workflows: WorkflowEntry[],
  deps: ExecuteDeps,
  armedAt: number,
  now = Date.now(),
): Promise<DispatchOutcome[]> {
  const due = dueIntervals(
    workflows.flatMap((entry) => (entry.workflow ? [entry.workflow] : [])),
    listRuns(deps.store),
    armedAt,
    now,
  );
  // Side by side: a long run of one workflow does not hold up the next one that is due.
  return Promise.all(
    due.map((workflow) => startOne(workflow, deps, undefined, now)),
  );
}

// Failure handling (failure.ts) schedules retries; this starts the ones whose backoff is over.
// A workflow that was switched off or deleted since is left alone, and one with another run
// still open waits for the next tick.
export async function dispatchRetries(
  workflows: WorkflowEntry[],
  deps: ExecuteDeps,
  now = Date.now(),
): Promise<Run[]> {
  const runs: Run[] = [];
  for (const { workflowId, runId } of dueRetries(deps.store, now)) {
    const workflow = workflows.find(
      (entry) => entry.id === workflowId,
    )?.workflow;
    if (!workflow?.enabled) continue;
    try {
      runs.push(await retryWorkflowRun(workflow, runId, deps));
    } catch {
      // Refused (another run is open): the retry stays due and is tried again next tick.
    }
  }
  return runs;
}
