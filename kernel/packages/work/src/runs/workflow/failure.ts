import { createHash } from "node:crypto";
import type { RouteStore } from "../decision/route.js";
import { listRuns, type Run } from "../run-ledger.js";
import type { Workflow } from "./workflow.js";

// T-346 (Phase 4b, increment 6): what happens after a workflow run fails.
//   on_fail: stop      nothing more; the run stays failed.
//   on_fail: escalate  leave a note in 00-inbox/escalations/ and open a failure record.
//   on_fail: retry     try again with backoff, up to `retries` times, then escalate.
// Whatever the setting, the same failure twice in a row stops and asks: retrying a failure that
// just repeated only spends tokens, so the run is escalated instead.
//
// A retry is scheduled, not slept on: a `workflow_retry` event says when it is due, and the
// service's 30 s tick starts it (dispatch.ts). A restart in between loses nothing.

const RETRY_EVENT = "workflow_retry";
const OUTCOME_EVENT = "workflow_failure";
const BACKOFF_START_MS = 30_000;
const BACKOFF_MAX_MS = 3_600_000;
const REASON_MAX = 300;

export type FailureEscalation = {
  workflowId: string;
  runId: string;
  reason: string;
  signature: string;
  // Why it is on the owner's desk.
  cause: "failed" | "retries-exhausted" | "repeated";
  attempts: number;
};

// The effects are optional so a caller that wires none still gets stop-and-record behaviour.
export type FailureEffects = {
  escalate?: (input: FailureEscalation) => Promise<void>;
  openFailureRecord?: (input: {
    workflowId: string;
    signature: string;
    title: string;
    mechanism: string;
  }) => Promise<void>;
};

export type FailureAction =
  | "stopped"
  | "retry-scheduled"
  | "escalated"
  | "repeat-stopped";

type FailureStore = Pick<RouteStore, "appendEvent" | "listEventsByType">;

// "step: Command exited 3 at 14:02:11 (pid 4821)" and the same text an hour later are the same
// failure: numbers, ids and hashes are dropped before comparing.
function shape(reason: string): string {
  return reason
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "#")
    .replace(/\b[0-9a-f]{8,}\b/g, "#")
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim();
}

// `<command>/<class>/<8 hex>`, the shape `ocean failures` expects.
export function failureSignature(workflowId: string, reason: string): string {
  const hash = createHash("sha1")
    .update(`${workflowId}\n${shape(reason)}`)
    .digest("hex")
    .slice(0, 8);
  return `workflow/StepFailed/${hash}`;
}

export function backoffMs(attempt: number): number {
  return Math.min(BACKOFF_START_MS * 4 ** attempt, BACKOFF_MAX_MS);
}

// How many retries came before this run: the length of its `retryOf` chain.
function attemptOf(runs: Run[], run: Run): number {
  let attempt = 0;
  let current: Run | undefined = run;
  const seen = new Set<string>();
  while (current?.retryOf && !seen.has(current.runId)) {
    seen.add(current.runId);
    attempt += 1;
    const parent: string = current.retryOf;
    current = runs.find((other) => other.runId === parent);
  }
  return attempt;
}

// The run before this one: the one it retries, else the latest earlier run of the workflow
// that was not just a refusal.
function previousRun(runs: Run[], run: Run): Run | undefined {
  if (run.retryOf) return runs.find((other) => other.runId === run.retryOf);
  return runs
    .filter(
      (other) =>
        other.workflowId === run.workflowId &&
        other.runId !== run.runId &&
        other.state !== "skipped" &&
        Date.parse(other.startedAt) <= Date.parse(run.startedAt),
    )
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
}

function note(store: FailureStore, run: Run, data: Record<string, unknown>) {
  store.appendEvent(
    run.sessionId,
    OUTCOME_EVENT,
    JSON.stringify({ runId: run.runId, ...data }),
  );
}

// Called once, right after a run is recorded as failed. Never throws: a problem in the failure
// path must not hide the failure itself.
export async function handleFailure(
  workflow: Workflow,
  failed: Run,
  deps: { store: FailureStore; effects: FailureEffects },
  now = Date.now(),
): Promise<FailureAction> {
  const reason = (failed.reason ?? "failed").slice(0, REASON_MAX);
  try {
    if (workflow.onFail === "stop") {
      note(deps.store, failed, { action: "stopped" });
      return "stopped";
    }
    const runs = listRuns(deps.store);
    const signature = failureSignature(workflow.id, reason);
    const attempt = attemptOf(runs, failed);
    const before = previousRun(runs, failed);
    const repeated =
      before?.state === "failed" &&
      failureSignature(workflow.id, before.reason ?? "failed") === signature;

    if (
      !repeated &&
      workflow.onFail === "retry" &&
      attempt < workflow.retries
    ) {
      const dueAt = now + backoffMs(attempt);
      deps.store.appendEvent(
        failed.sessionId,
        RETRY_EVENT,
        JSON.stringify({
          runId: failed.runId,
          workflowId: workflow.id,
          attempt: attempt + 1,
          dueAt,
        }),
      );
      note(deps.store, failed, {
        action: "retry-scheduled",
        attempt: attempt + 1,
        dueAt,
      });
      return "retry-scheduled";
    }

    const cause: FailureEscalation["cause"] = repeated
      ? "repeated"
      : workflow.onFail === "retry"
        ? "retries-exhausted"
        : "failed";
    const escalation = {
      workflowId: workflow.id,
      runId: failed.runId,
      reason,
      signature,
      cause,
      attempts: attempt + 1,
    };
    await deps.effects.escalate?.(escalation);
    await deps.effects
      .openFailureRecord?.({
        workflowId: workflow.id,
        signature,
        title: `Workflow ${workflow.id} fails: ${shape(reason).slice(0, 80)}`,
        mechanism: `Not triaged yet: workflow ${workflow.id} failed (${reason}). Replace this with why it happens.`,
      })
      .catch(() => {
        // A signature that already has a record is the expected case on a repeat.
      });
    note(deps.store, failed, { action: cause, signature });
    return repeated ? "repeat-stopped" : "escalated";
  } catch {
    return "stopped";
  }
}

// Retries whose time has come and that have not been started yet: the failed run has no run
// that points back at it. The caller starts them and the executor's own rules (one open run
// per workflow) still apply.
export function dueRetries(
  store: FailureStore,
  now: number,
): Array<{ workflowId: string; runId: string }> {
  const runs = listRuns(store);
  const started = new Set(
    runs.flatMap((run) => (run.retryOf ? [run.retryOf] : [])),
  );
  const due: Array<{ workflowId: string; runId: string }> = [];
  for (const event of store.listEventsByType([RETRY_EVENT])) {
    try {
      const data = JSON.parse(event.data) as {
        runId: string;
        workflowId: string;
        dueAt: number;
      };
      if (data.dueAt <= now && !started.has(data.runId))
        due.push({ workflowId: data.workflowId, runId: data.runId });
    } catch {}
  }
  return due;
}
