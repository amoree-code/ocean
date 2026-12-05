import { projectsWithTasks } from "@ocean/core/shared/project-resolution.js";
import { listQueue, type QueueItem } from "@ocean/work/runs/decision/ledger.js";
import { listRuns, type Run } from "@ocean/work/runs/run-ledger.js";
import { openSessionStoreReadOnly } from "@ocean/work/sessions/session-store.js";
import { listTasks } from "@ocean/work/tasks/list-tasks.js";

// What the companion knows about the owner's work when he talks to it (T-347 S7v C): his open
// tasks, what waits on him in the approval queue, and the runs going now. Read-only and short,
// so a question like "what am I working on?" is answered in the talk turn itself, without an
// agent run. Built fresh per turn from the same data /tasks, /queue and /runs serve.

export type DigestTask = {
  id: string;
  title: string;
  state: string;
  project: string;
  next: string;
  updatedMs: number;
};

export type WorkFacts = {
  tasks: DigestTask[];
  queue: QueueItem[];
  runs: Run[];
};

const CLOSED = new Set(["done", "cancelled", "canceled", "archived"]);
const TASKS_MAX = 15;
const QUEUE_MAX = 8;
const RUNS_MAX = 8;
const FAILED_WINDOW_MS = 24 * 3600_000;
const TEXT_MAX = 140;
// The order a spoken answer should lead with: what moves now, then what waits, then the rest.
const STATE_ORDER = ["active", "blocked", "in-qa", "waiting", "paused", "todo"];

const clip = (text: string, max = TEXT_MAX) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

const rank = (state: string) => {
  const index = STATE_ORDER.indexOf(state);
  return index === -1 ? STATE_ORDER.length : index;
};

function age(fromIso: string, now: number): string {
  const ms = now - Date.parse(fromIso);
  if (!Number.isFinite(ms) || ms < 0) return "";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

// Plain lines for the model, each list capped, with the true count when it was cut.
export function formatWorkDigest(facts: WorkFacts, now = Date.now()): string {
  const open = facts.tasks
    .filter((task) => !CLOSED.has(task.state))
    .sort((a, b) => rank(a.state) - rank(b.state) || b.updatedMs - a.updatedMs);
  const lines: string[] = [];
  lines.push(`Open tasks (${open.length}):`);
  if (!open.length) lines.push("- none");
  for (const task of open.slice(0, TASKS_MAX)) {
    const next = task.next ? ` — next: ${clip(task.next, 100)}` : "";
    lines.push(
      `- ${task.id} [${task.state}] (${task.project}) ${clip(task.title)}${next}`,
    );
  }
  if (open.length > TASKS_MAX)
    lines.push(`- …and ${open.length - TASKS_MAX} more`);

  lines.push(`Waiting for his approval (${facts.queue.length}):`);
  if (!facts.queue.length) lines.push("- nothing");
  for (const item of facts.queue.slice(0, QUEUE_MAX)) {
    const { action } = item;
    lines.push(
      `- ${action.op} ${clip(action.target, 80)} for ${action.profile}, queued ${age(item.queuedAt, now)}`,
    );
  }
  if (facts.queue.length > QUEUE_MAX)
    lines.push(`- …and ${facts.queue.length - QUEUE_MAX} more`);

  const runLine = (run: Run) => {
    const what = clip(run.label ?? run.taskId ?? run.source, 80);
    const who = run.profile ? ` for ${run.profile}` : "";
    const why = run.reason ? ` (${clip(run.reason, 80)})` : "";
    return `- ${what}${who}, started ${age(run.startedAt, now)}${why}`;
  };
  const section = (title: string, runs: Run[]) => {
    if (!runs.length) return;
    lines.push(`${title} (${runs.length}):`);
    for (const run of runs.slice(0, RUNS_MAX)) lines.push(runLine(run));
    if (runs.length > RUNS_MAX)
      lines.push(`- …and ${runs.length - RUNS_MAX} more`);
  };
  const running = facts.runs.filter((run) => run.state === "running");
  lines.push(`Running now (${running.length}):`);
  if (!running.length) lines.push("- nothing");
  for (const run of running.slice(0, RUNS_MAX)) lines.push(runLine(run));
  section(
    "Runs paused for approval",
    facts.runs.filter((run) => run.state === "waiting-approval"),
  );
  section(
    "Runs queued to start",
    facts.runs.filter((run) => run.state === "queued"),
  );
  // A schedule that keeps failing the same way is one line with a count, the latest first.
  const failed = facts.runs.filter(
    (run) =>
      run.state === "failed" &&
      now - Date.parse(run.updatedAt) < FAILED_WINDOW_MS,
  );
  const groups = new Map<string, { run: Run; count: number }>();
  for (const run of failed) {
    const key = [run.label ?? run.taskId ?? run.source, run.profile, run.reason]
      .map(String)
      .join("\u0000");
    const group = groups.get(key);
    if (!group) groups.set(key, { run, count: 1 });
    else {
      group.count++;
      if (run.startedAt > group.run.startedAt) group.run = run;
    }
  }
  if (failed.length) {
    lines.push(`Runs that failed in the last day (${failed.length}):`);
    const list = [...groups.values()];
    for (const { run, count } of list.slice(0, RUNS_MAX))
      lines.push(
        count > 1
          ? runLine(run).replace(
              ", started ",
              `, failed ${count} times, last started `,
            )
          : runLine(run),
      );
    if (list.length > RUNS_MAX)
      lines.push(`- …and ${list.length - RUNS_MAX} more kinds`);
  }
  return lines.join("\n");
}

async function readTasks(): Promise<DigestTask[]> {
  const tasks: DigestTask[] = [];
  for (const project of await projectsWithTasks())
    for (const task of await listTasks(undefined, project))
      tasks.push({
        id: task.id,
        title: task.title,
        state: task.state || "todo",
        project,
        next: task.next,
        updatedMs: Date.parse(task.updatedAt) || 0,
      });
  return tasks;
}

async function readLedgerFacts(): Promise<Pick<WorkFacts, "queue" | "runs">> {
  let store: Awaited<ReturnType<typeof openSessionStoreReadOnly>>;
  try {
    store = await openSessionStoreReadOnly();
  } catch {
    return { queue: [], runs: [] };
  }
  try {
    return { queue: listQueue(store), runs: listRuns(store, {}) };
  } finally {
    store.close();
  }
}

export type WorkDigest = () => Promise<string | null>;

// The digest, or null when the work could not be read: talk still answers without it.
export const readWorkDigest: WorkDigest = async () => {
  try {
    const [tasks, ledger] = await Promise.all([readTasks(), readLedgerFacts()]);
    return formatWorkDigest({ tasks, ...ledger });
  } catch {
    return null;
  }
};
