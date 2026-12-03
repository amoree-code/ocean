import type { EventHub } from "@ocean/services/api/events.js";
import { listQueue } from "@ocean/work/runs/decision/ledger.js";
import {
  listRuns,
  type Run,
  TERMINAL_STATES,
} from "@ocean/work/runs/run-ledger.js";
import { openSessionStoreReadOnly } from "@ocean/work/sessions/session-store.js";

// The ledger is written by other processes (the CLI, the scheduler, workflows), so the service
// learns of a change by reading it: one `queue` event when the waiting set differs, one `run`
// event per run that changed state, and one `cost` event when a run ended (spend moved).
// Payloads carry ids and states only, never prompt text or action detail; clients fetch the rest.

export type LedgerSnapshot = {
  queue: string[];
  runs: Map<string, Pick<Run, "state" | "source" | "profile">>;
};

export type LedgerEvent = { type: "queue" | "run" | "cost"; data: unknown };

const POLL_MS = 5_000;

export function diffLedger(
  before: LedgerSnapshot,
  after: LedgerSnapshot,
): LedgerEvent[] {
  const events: LedgerEvent[] = [];
  if (before.queue.join() !== after.queue.join())
    events.push({
      type: "queue",
      data: { count: after.queue.length, ids: after.queue },
    });
  for (const [runId, run] of after.runs) {
    const was = before.runs.get(runId);
    if (was?.state === run.state) continue;
    events.push({
      type: "run",
      data: {
        runId,
        state: run.state,
        source: run.source,
        profile: run.profile,
      },
    });
    if (TERMINAL_STATES.includes(run.state))
      events.push({ type: "cost", data: { reason: "run-ended", runId } });
  }
  return events;
}

export async function readSnapshot(): Promise<LedgerSnapshot | null> {
  let store: Awaited<ReturnType<typeof openSessionStoreReadOnly>>;
  try {
    store = await openSessionStoreReadOnly();
  } catch (error) {
    // No database yet is an empty ledger, so the first run to appear is announced; any other
    // failure is unknown state and the look is skipped.
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? { queue: [], runs: new Map() }
      : null;
  }
  try {
    return {
      queue: listQueue(store)
        .map((item) => item.actionId)
        .sort(),
      runs: new Map(
        listRuns(store).map((run) => [
          run.runId,
          { state: run.state, source: run.source, profile: run.profile },
        ]),
      ),
    };
  } finally {
    store.close();
  }
}

// The first look only takes the baseline, so a restart announces nothing.
export function watchLedger(events: EventHub): NodeJS.Timeout {
  let last: LedgerSnapshot | undefined;
  const look = async () => {
    const now = await readSnapshot();
    if (!now) return;
    if (last) for (const event of diffLedger(last, now)) events.publish(event);
    last = now;
  };
  void look();
  const timer = setInterval(look, POLL_MS);
  timer.unref();
  return timer;
}
