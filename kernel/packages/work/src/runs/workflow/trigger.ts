import type { Run } from "../run-ledger.js";
import type { EventTriggerKind, Workflow } from "./workflow.js";

// T-346 increment 3: what a trigger matches. Pure: a TriggerEvent says what happened, and
// `matchWorkflows` says which enabled workflows it starts.
//
//   event     an Ocean event: `event task.completed` fires on the event named task.completed
//   webhook   `webhook deploys` fires on POST /triggers/webhook/deploys
//   composio  `composio github_commit_event` fires on that Composio trigger slug
//   file      `file 04-projects/notes` fires when that file, or a file under that folder, changes

export type TriggerEvent = {
  kind: EventTriggerKind;
  // Usually one name. A file event lists every path that changed in one look.
  names: string[];
  payload?: unknown;
};

function nameMatches(kind: EventTriggerKind, wanted: string, name: string) {
  if (kind === "file") return name === wanted || name.startsWith(`${wanted}/`);
  return name === wanted;
}

export function matchWorkflows(
  workflows: Workflow[],
  event: TriggerEvent,
): Workflow[] {
  return workflows.filter((workflow) => {
    const trigger = workflow.trigger;
    return (
      workflow.enabled &&
      trigger.kind === event.kind &&
      event.names.some((name) =>
        nameMatches(trigger.kind as EventTriggerKind, trigger.name, name),
      )
    );
  });
}

// A Composio trigger delivery: the slug is in `metadata.trigger_slug`, the payload in `data`.
// Anything else is not a Composio trigger and returns null. The slug is lowercased so it
// compares with the workflow file's `composio <slug>`.
export function composioEvent(body: unknown): TriggerEvent | null {
  if (!body || typeof body !== "object") return null;
  const record = body as {
    metadata?: { trigger_slug?: unknown };
    data?: unknown;
  };
  const slug = record.metadata?.trigger_slug;
  if (typeof slug !== "string" || !slug.trim()) return null;
  return {
    kind: "composio",
    names: [slug.trim().toLowerCase()],
    payload: record.data ?? null,
  };
}

// Workflows whose `every <n><unit>` is up. The clock starts at the workflow's last run of any
// kind (a skipped run counts, so a blocked one is refused once per interval, not on every
// look), and for a workflow that never ran, at `armedAt` (when the service started), so a
// restart does not fire everything at once.
export function dueIntervals(
  workflows: Workflow[],
  runs: Run[],
  armedAt: number,
  now: number,
): Workflow[] {
  return workflows.filter((workflow) => {
    const trigger = workflow.trigger;
    if (!workflow.enabled || trigger.kind !== "interval") return false;
    const last = Math.max(
      armedAt,
      ...runs
        .filter((run) => run.workflowId === workflow.id)
        .map((run) => Date.parse(run.startedAt)),
    );
    return now - last >= trigger.intervalMs;
  });
}
