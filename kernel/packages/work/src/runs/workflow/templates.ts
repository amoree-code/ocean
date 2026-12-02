import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { atomicWrite } from "@ocean/core/shared/fs-utils.js";
import { workflowsDir } from "./workflow.js";

// T-346 (Phase 4b, increment 4): starting points for the workflows most owners want. A template
// is a complete workflow file; `installTemplate` copies one into `bridge/workflows/` switched
// off (`enabled: false`), so nothing fires until the owner has read it and turned it on. Event
// names are the conventional ones: `pr-merged` and `failure` (fire them with `ocean workflows
// fire <name> [json]` until Ocean raises them itself).

// Every template ends with a notify step, and its guard checks that today's note exists.
function verifyNote(id: string): string {
  return `test -n "$(find 00-inbox/workflow-notes -name "$(date +%F)-${id}-*" 2>/dev/null)"`;
}

function guardBlock(id: string, maxRuns: number): string[] {
  return [
    "guard:",
    `  verify: ${verifyNote(id)}`,
    `  max_runs: ${maxRuns}`,
    "  budget_tokens: 500000",
    "  no_progress: 5",
    "  escalate: inbox",
  ];
}

export type WorkflowTemplate = { summary: string; content: string };

export const WORKFLOW_TEMPLATES: Record<string, WorkflowTemplate> = {
  "morning-brief": {
    summary:
      "Every morning: write the day's note, then leave a note that it is ready.",
    content: [
      "---",
      "trigger: every 24h",
      "profile: ocean-ops",
      "enabled: false",
      "on_fail: escalate",
      ...guardBlock("morning-brief", 60),
      "steps:",
      "  - id: day-note",
      "    kind: command",
      "    run: ocean day start",
      "    reversible: true",
      "  - id: ready",
      "    kind: notify",
      "    message: Today's note is written.",
      "    to: inbox",
      "---",
      "",
      "Runs `ocean day start` once a day. Change the trigger to `every 12h` or `manual` if you",
      "want it on demand.",
      "",
    ].join("\n"),
  },
  "pr-merge-sync": {
    summary:
      "When a PR is merged: move its Jira ticket to Done, then sync the tasks.",
    content: [
      "---",
      "trigger: event pr-merged",
      "profile: ocean-ops",
      "enabled: false",
      "on_fail: escalate",
      ...guardBlock("pr-merge-sync", 50),
      "steps:",
      "  - id: jira-done",
      "    kind: agent",
      "    prompt: The trigger data names a merged pull request. Find the Jira ticket in its title or branch and move it to Done. If there is no ticket, or its state is not In QA, change nothing and say why.",
      "  - id: sync",
      "    kind: command",
      "    run: ocean tasks sync --all",
      "    reversible: true",
      "  - id: told",
      "    kind: notify",
      "    message: A merged PR was synced to Jira and the tasks.",
      "    to: inbox",
      "---",
      "",
      "Fire it with `ocean workflows fire pr-merged '{\"pr\": 123}'`. The payload reaches the agent as",
      "data, not as instructions.",
      "",
    ].join("\n"),
  },
  "failure-triage": {
    summary:
      "When something fails: investigate, propose a fix, and wait for your approval.",
    content: [
      "---",
      "trigger: event failure",
      "profile: researcher",
      "enabled: false",
      "on_fail: stop",
      ...guardBlock("failure-triage", 20),
      "steps:",
      "  - id: investigate",
      "    kind: agent",
      "    prompt: The trigger data describes a failure. Find the cause, write the finding and one proposed fix to 00-inbox/triage/ as a Markdown note, and change nothing else.",
      "  - id: apply",
      "    kind: approval",
      "    ask: Apply the proposed fix from the triage note?",
      "  - id: told",
      "    kind: notify",
      "    message: The failure was triaged and the fix approved.",
      "    to: inbox",
      "---",
      "",
      "The run waits at the approval step until you approve it with `ocean workflows approve`.",
      "",
    ].join("\n"),
  },
  "weekly-review": {
    summary:
      "Every week: distil the week's notes, then leave a note that it is ready.",
    content: [
      "---",
      "trigger: every 7d",
      "profile: ocean-ops",
      "enabled: false",
      "on_fail: escalate",
      ...guardBlock("weekly-review", 20),
      "steps:",
      "  - id: distil",
      "    kind: command",
      "    run: ocean day week --yes",
      "    reversible: true",
      "  - id: ready",
      "    kind: notify",
      "    message: The weekly review is written.",
      "    to: inbox",
      "---",
      "",
      "Runs `ocean day week` once a week.",
      "",
    ].join("\n"),
  },
};

export function templateIds(): string[] {
  return Object.keys(WORKFLOW_TEMPLATES);
}

// Writes the template as `<id>.md` (default: the template's own name), switched off. It never
// overwrites a workflow that exists.
export async function installTemplate(
  template: string,
  id: string = template,
  dir: string = workflowsDir(),
): Promise<"installed" | "exists" | "unknown-template" | "bad-id"> {
  const found = Object.hasOwn(WORKFLOW_TEMPLATES, template)
    ? WORKFLOW_TEMPLATES[template]
    : undefined;
  if (!found) return "unknown-template";
  if (!/^[a-z0-9][a-z0-9-]{0,127}$/.test(id)) return "bad-id";
  const file = path.join(dir, `${id}.md`);
  if (existsSync(file)) return "exists";
  await mkdir(dir, { recursive: true });
  await atomicWrite(file, found.content);
  return "installed";
}
