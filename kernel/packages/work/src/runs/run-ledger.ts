import type { SessionStorePort } from "@ocean/core/domain/ports/session-store-port.js";

// T-346 (Phase 4b, increment 1): one Run record for everything Ocean executes. Not a table:
// a run is a series of `run_state` events in `session_events` (no migration); the latest event
// per runId is the run's state. For an agent run the runId is its session id, so a run links to
// the transcript, cost and events Ocean already keeps.

const RUN_EVENT = "run_state";

export const RUN_STATES = [
  "queued",
  "running",
  "waiting-approval",
  "done",
  "failed",
  "cancelled",
  "skipped",
] as const;
export type RunState = (typeof RUN_STATES)[number];

export const RUN_SOURCES = ["task", "schedule", "workflow", "ask"] as const;
export type RunSource = (typeof RUN_SOURCES)[number];

export const TERMINAL_STATES: readonly RunState[] = [
  "done",
  "failed",
  "cancelled",
  "skipped",
];

// queued -> running -> waiting-approval <-> running -> done | failed; a queued or waiting run can
// be cancelled or skipped. Terminal states are final: a retry is a new run that names the old one.
const NEXT: Record<RunState, readonly RunState[]> = {
  queued: ["running", "waiting-approval", "cancelled", "skipped", "failed"],
  running: ["waiting-approval", "done", "failed", "cancelled"],
  "waiting-approval": ["running", "queued", "cancelled", "skipped", "failed"],
  done: [],
  failed: [],
  cancelled: [],
  skipped: [],
};

export type RunStore = Pick<
  SessionStorePort,
  "appendEvent" | "listEventsByType"
>;

export type RunIdentity = {
  source: RunSource;
  profile?: string | null;
  taskId?: string | null;
  // The workflow run (or loop) this run is a step of.
  parentRunId?: string | null;
  workflowId?: string | null;
  // The run this one retries.
  retryOf?: string | null;
  label?: string | null;
};

type RunEventData = Partial<RunIdentity> & {
  runId: string;
  state: RunState;
  reason?: string | null;
  costUsd?: number | null;
};

export type Run = {
  runId: string;
  sessionId: string;
  state: RunState;
  source: RunSource;
  profile: string | null;
  taskId: string | null;
  parentRunId: string | null;
  workflowId: string | null;
  retryOf: string | null;
  label: string | null;
  // Why it is in this state (failure message, approval reason, skip reason).
  reason: string | null;
  costUsd: number | null;
  startedAt: string;
  updatedAt: string;
};

function parse(data: string): RunEventData | null {
  try {
    const value = JSON.parse(data) as RunEventData;
    return typeof value?.runId === "string" && RUN_STATES.includes(value.state)
      ? value
      : null;
  } catch {
    return null;
  }
}

// Folds the events of one run into its record; later events override earlier fields, and an
// event that skips a field keeps what the run already knew (the first event names the source).
function fold(
  events: { sessionId: string; data: string; createdAt: string }[],
) {
  const runs = new Map<string, Run>();
  for (const event of events) {
    const data = parse(event.data);
    if (!data) continue;
    const before = runs.get(data.runId);
    runs.set(data.runId, {
      runId: data.runId,
      sessionId: before?.sessionId ?? event.sessionId,
      state: data.state,
      source: data.source ?? before?.source ?? "ask",
      profile: data.profile ?? before?.profile ?? null,
      taskId: data.taskId ?? before?.taskId ?? null,
      parentRunId: data.parentRunId ?? before?.parentRunId ?? null,
      workflowId: data.workflowId ?? before?.workflowId ?? null,
      retryOf: data.retryOf ?? before?.retryOf ?? null,
      label: data.label ?? before?.label ?? null,
      reason: data.reason ?? null,
      costUsd: data.costUsd ?? before?.costUsd ?? null,
      startedAt: before?.startedAt ?? event.createdAt,
      updatedAt: event.createdAt,
    });
  }
  return runs;
}

export function currentRun(store: RunStore, runId: string): Run | null {
  return fold(store.listEventsByType([RUN_EVENT])).get(runId) ?? null;
}

// Records a state change. The first event of a run must carry its `source`; a transition the
// state machine does not allow throws, so a finished run can never come back to life.
export function recordRunState(
  store: RunStore,
  sessionId: string,
  input: {
    runId: string;
    state: RunState;
    reason?: string | null;
    costUsd?: number | null;
  } & Partial<RunIdentity>,
): Run {
  const before = currentRun(store, input.runId);
  if (!before && !input.source)
    throw new Error(`Run ${input.runId} needs a source on its first event`);
  if (before && !NEXT[before.state].includes(input.state))
    throw new Error(
      `Run ${input.runId} cannot go from ${before.state} to ${input.state}`,
    );
  store.appendEvent(
    sessionId,
    RUN_EVENT,
    JSON.stringify(input satisfies RunEventData),
  );
  return currentRun(store, input.runId) as Run;
}

export type RunFilter = {
  state?: RunState;
  source?: RunSource;
  profile?: string;
  taskId?: string;
  parentRunId?: string;
};

// Newest activity first.
export function listRuns(store: RunStore, filter: RunFilter = {}): Run[] {
  return [...fold(store.listEventsByType([RUN_EVENT])).values()]
    .filter(
      (run) =>
        (!filter.state || run.state === filter.state) &&
        (!filter.source || run.source === filter.source) &&
        (!filter.profile || run.profile === filter.profile) &&
        (!filter.taskId || run.taskId === filter.taskId) &&
        (!filter.parentRunId || run.parentRunId === filter.parentRunId),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

// The board the companion shows: Now / Waiting on you / Next / Done / Failed.
export type RunBoard = {
  now: Run[];
  waiting: Run[];
  next: Run[];
  done: Run[];
  failed: Run[];
};

export function runBoard(runs: Run[]): RunBoard {
  const pick = (...states: RunState[]) =>
    runs.filter((run) => states.includes(run.state));
  return {
    now: pick("running"),
    waiting: pick("waiting-approval"),
    next: pick("queued"),
    done: pick("done"),
    failed: pick("failed", "cancelled", "skipped"),
  };
}

// A run whose process died (crash, kill -9, power loss) never records an end, so it stays
// "running" for good. Closes the open runs (running or waiting for approval) whose last event is
// older than `olderThanMs` as cancelled, with the reason written on the record. `isLive` names a
// run's session that is still working (its session saw activity inside the window): that run is
// left alone, since a long run records state events only when its state changes. Returns the
// runs closed.
export function reconcileStaleRuns(
  store: RunStore,
  olderThanMs: number,
  options: {
    now?: number;
    isLive?: (run: Run) => boolean;
    apply?: boolean;
  } = {},
): Run[] {
  if (!Number.isFinite(olderThanMs) || olderThanMs <= 0)
    throw new Error("Stale-run threshold must be positive");
  const cutoff = new Date(
    (options.now ?? Date.now()) - olderThanMs,
  ).toISOString();
  const stale = listRuns(store).filter(
    (run) =>
      (run.state === "running" || run.state === "waiting-approval") &&
      run.updatedAt < cutoff &&
      !options.isLive?.(run),
  );
  if (options.apply === false) return stale;
  return stale.map((run) =>
    recordRunState(store, run.sessionId, {
      runId: run.runId,
      state: "cancelled",
      reason: "no end state was recorded; the process ended without one",
    }),
  );
}
