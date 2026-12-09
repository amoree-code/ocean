import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  guardProblems,
  type LoopGuard,
} from "@ocean/core/domain/runs/loop-guard.js";
import { atomicWrite } from "@ocean/core/shared/fs-utils.js";
import { oceanPath, SYSTEM_DIR } from "@ocean/core/shared/paths.js";

// T-346 (Phase 4b, increment 2): a workflow is a Markdown file, `bridge/workflows/<id>.md`.
// The frontmatter is the definition, the body is the owner's notes. v1 is flat: an ordered list
// of steps, no branches. A workflow only ever *describes* work; running it goes through the
// same decision check as everything else (plan.ts, then the executor).
//
//   ---
//   trigger: every 24h        # or: manual | event <name> | webhook <name> | composio <slug> | file <path>
//   profile: researcher
//   enabled: true
//   on_fail: escalate         # escalate | stop | retry
//   guard:
//     verify: test -s report.md
//     max_runs: 30
//     budget_tokens: 1500000
//     no_progress: 14
//     escalate: inbox
//   steps:
//     - id: watch
//       kind: agent
//       prompt: Run the watcher and write the report.
//     - id: tidy
//       kind: command
//       run: rm -f /tmp/watch.lock
//       reversible: true
//     - id: ok
//       kind: approval
//       ask: Send the report?
//     - id: tell
//       kind: notify
//       message: Report is ready.
//   ---

const STEP_KINDS = ["agent", "command", "approval", "notify"] as const;
type StepKind = (typeof STEP_KINDS)[number];

const ON_FAIL = ["escalate", "stop", "retry"] as const;
type OnFail = (typeof ON_FAIL)[number];

// Every step carries what the decision check needs. The owner wrote the file, so confidence
// defaults to high; a step that is less sure says so.
type StepBase = {
  id: string;
  confidence: number;
  money: boolean;
  newRecipient: boolean;
};

export type WorkflowStep = StepBase &
  (
    | {
        kind: "agent";
        prompt: string;
        profile: string | null;
        // Names an inbox note the agent's final text is saved to (the agent itself stays read-only).
        save: string | null;
      }
    | {
        kind: "command";
        run: string;
        reversible: boolean;
        // Keeps the command's output for the agent steps after it, as data.
        capture: boolean;
      }
    | { kind: "approval"; ask: string }
    | { kind: "notify"; message: string; to: string }
  );

// T-346 increment 3: besides the clock, a workflow can start on an Ocean event, a webhook, a
// Composio trigger or a file change. `name` is the event name, hook name, trigger slug or the
// path (relative to the Ocean root); trigger.ts matches them to what happened.
const EVENT_TRIGGERS = ["event", "webhook", "composio", "file"] as const;
export type EventTriggerKind = (typeof EVENT_TRIGGERS)[number];

type Trigger =
  | { kind: "manual" }
  | { kind: "interval"; intervalMs: number; text: string }
  | { kind: EventTriggerKind; name: string; text: string };

export type Workflow = {
  id: string;
  trigger: Trigger;
  profile: string;
  enabled: boolean;
  onFail: OnFail;
  retries: number;
  guard: LoopGuard | null;
  steps: WorkflowStep[];
  notes: string;
};

export type WorkflowEntry =
  | { id: string; workflow: Workflow; problems: [] }
  | { id: string; workflow: null; problems: string[] };

const WORKFLOW_ID = /^[a-z0-9][a-z0-9-]{0,127}$/;
const KEY_LINE = /^([A-Za-z_][\w-]*):(?:[ \t]+(.*))?$/;

type Scalar = string | number | boolean;
type Node = Scalar | null | Node[] | { [key: string]: Node };
type Line = { indent: number; text: string; no: number };

function parseScalar(raw: string): Scalar {
  const text = raw.trim();
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    try {
      return JSON.parse(text) as string;
    } catch {
      return text.slice(1, -1);
    }
  }
  if (text.startsWith("'") && text.endsWith("'") && text.length >= 2)
    return text.slice(1, -1).replace(/''/g, "'");
  if (text === "true") return true;
  if (text === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  return text;
}

// A small, strict YAML subset: `key: value` maps, nested maps and `- ` lists of maps, two-space
// indent, one value per line. Anything else is an error with a line number, never a guess.
function parseBlock(
  lines: Line[],
  start: number,
  indent: number,
): [Node, number] {
  const first = lines[start];
  if (first?.text.startsWith("- ") || first?.text === "-") {
    const items: Node[] = [];
    let i = start;
    while (i < lines.length && lines[i].indent === indent) {
      const line = lines[i];
      if (!(line.text.startsWith("- ") || line.text === "-"))
        throw new Error(`line ${line.no}: expected a list item ("- ")`);
      const content = line.text.slice(2).trim();
      const sub: Line[] = [];
      if (content) sub.push({ indent: indent + 2, text: content, no: line.no });
      i += 1;
      while (i < lines.length && lines[i].indent > indent) {
        sub.push(lines[i]);
        i += 1;
      }
      if (!sub.length) throw new Error(`line ${line.no}: empty list item`);
      const [item] = parseBlock(sub, 0, sub[0].indent);
      items.push(item);
    }
    return [items, i];
  }
  const map: { [key: string]: Node } = {};
  let i = start;
  while (i < lines.length && lines[i].indent >= indent) {
    const line = lines[i];
    if (line.indent !== indent)
      throw new Error(`line ${line.no}: unexpected indentation`);
    const match = KEY_LINE.exec(line.text);
    if (!match) throw new Error(`line ${line.no}: expected "key: value"`);
    const [, key, rest] = match;
    if (key in map) throw new Error(`line ${line.no}: duplicate key "${key}"`);
    i += 1;
    if (rest !== undefined && rest !== "") {
      map[key] = parseScalar(rest);
    } else if (i < lines.length && lines[i].indent > indent) {
      const [child, next] = parseBlock(lines, i, lines[i].indent);
      map[key] = child;
      i = next;
    } else map[key] = null;
  }
  return [map, i];
}

function toLines(text: string): Line[] {
  const lines: Line[] = [];
  text.split("\n").forEach((raw, index) => {
    if (!raw.trim() || raw.trim().startsWith("#")) return;
    if (raw.includes("\t"))
      throw new Error(`line ${index + 1}: tabs are not allowed, use spaces`);
    const indent = raw.length - raw.trimStart().length;
    lines.push({ indent, text: raw.trim(), no: index + 1 });
  });
  return lines;
}

function split(content: string): { front: string; body: string } | null {
  const text = content.replace(/\r\n/g, "\n");
  if (!text.startsWith("---\n")) return null;
  const end = text.indexOf("\n---", 4);
  if (end === -1) return null;
  const after = text.indexOf("\n", end + 4);
  return {
    front: text.slice(4, end),
    body: after === -1 ? "" : text.slice(after + 1),
  };
}

const DURATION = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)$/;
const UNIT_MS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

const TRIGGER_NAME = /^[a-z0-9][a-z0-9._-]*$/;

// A file trigger names a path inside the Ocean root: relative, no `..`. The others are slugs.
function triggerNameProblem(
  kind: EventTriggerKind,
  name: string,
): string | null {
  if (kind === "file") {
    const parts = name.split("/");
    return name.startsWith("/") ||
      parts.includes("..") ||
      parts.some((part) => part === "")
      ? `a file trigger must be a path inside the Ocean root, like "04-projects/notes.md" (got "${name}")`
      : null;
  }
  return TRIGGER_NAME.test(name)
    ? null
    : `a ${kind} name uses lowercase letters, digits, "." "_" "-" (got "${name}")`;
}

function parseTrigger(value: Node | undefined, problems: string[]): Trigger {
  if (typeof value !== "string" || !value.trim()) {
    problems.push(
      'trigger: required ("manual", "every 24h", "event <name>", …)',
    );
    return { kind: "manual" };
  }
  const text = value.trim();
  if (text === "manual") return { kind: "manual" };
  const every = /^every\s+(.+)$/.exec(text);
  const duration = every ? DURATION.exec(every[1].trim()) : null;
  if (duration) {
    const intervalMs = Math.round(
      Number(duration[1]) * UNIT_MS[duration[2] as keyof typeof UNIT_MS],
    );
    if (intervalMs >= 1000) return { kind: "interval", intervalMs, text };
    problems.push("trigger: an interval must be at least 1s");
  } else {
    const named = /^(event|webhook|composio|file)\s+(\S+)$/.exec(text);
    if (named) {
      const kind = named[1] as EventTriggerKind;
      const name = named[2];
      const bad = triggerNameProblem(kind, name);
      if (!bad) return { kind, name, text };
      problems.push(`trigger: ${bad}`);
    } else
      problems.push(
        `trigger: "${text}" is not one of: manual, every <n><ms|s|m|h|d>, event <name>, webhook <name>, composio <slug>, file <path>`,
      );
  }
  return { kind: "manual" };
}

function str(
  map: { [key: string]: Node },
  key: string,
  where: string,
  problems: string[],
): string {
  const value = map[key];
  if (typeof value === "string" && value.trim()) return value;
  problems.push(`${where}: ${key} is required`);
  return "";
}

function flag(
  map: { [key: string]: Node },
  key: string,
  where: string,
  problems: string[],
): boolean {
  const value = map[key];
  if (value === undefined || value === null) return false;
  if (typeof value === "boolean") return value;
  problems.push(`${where}: ${key} must be true or false`);
  return false;
}

const BASE_KEYS = ["id", "kind", "confidence", "money", "new_recipient"];
const KIND_KEYS: Record<StepKind, string[]> = {
  agent: ["prompt", "profile", "save"],
  command: ["run", "reversible", "capture"],
  approval: ["ask"],
  notify: ["message", "to"],
};

function parseStep(
  node: Node,
  index: number,
  problems: string[],
): WorkflowStep | null {
  const where = `steps[${index}]`;
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    problems.push(`${where}: a step is a set of "key: value" lines`);
    return null;
  }
  const step = node as { [key: string]: Node };
  const kind = step.kind;
  if (typeof kind !== "string" || !STEP_KINDS.includes(kind as StepKind)) {
    problems.push(`${where}: kind must be one of ${STEP_KINDS.join(", ")}`);
    return null;
  }
  const stepKind = kind as StepKind;
  const id = str(step, "id", where, problems);
  if (id && !WORKFLOW_ID.test(id))
    problems.push(`${where}: id "${id}" must be lowercase letters, digits, -`);
  for (const key of Object.keys(step))
    if (![...BASE_KEYS, ...KIND_KEYS[stepKind]].includes(key))
      problems.push(`${where}: unknown key "${key}" for a ${stepKind} step`);
  let confidence = 0.9;
  if (step.confidence !== undefined && step.confidence !== null) {
    if (
      typeof step.confidence === "number" &&
      step.confidence >= 0 &&
      step.confidence <= 1
    )
      confidence = step.confidence;
    else problems.push(`${where}: confidence must be a number from 0 to 1`);
  }
  const base: StepBase = {
    id,
    confidence,
    money: flag(step, "money", where, problems),
    newRecipient: flag(step, "new_recipient", where, problems),
  };
  switch (stepKind) {
    case "agent": {
      const profile = step.profile;
      const save = step.save;
      if (save !== undefined && save !== null) {
        if (typeof save !== "string" || !WORKFLOW_ID.test(save))
          problems.push(
            `${where}: save "${String(save)}" must be lowercase letters, digits, -`,
          );
      }
      return {
        ...base,
        kind: "agent",
        prompt: str(step, "prompt", where, problems),
        profile: typeof profile === "string" && profile ? profile : null,
        save: typeof save === "string" && save ? save : null,
      };
    }
    case "command":
      return {
        ...base,
        kind: "command",
        run: str(step, "run", where, problems),
        reversible: flag(step, "reversible", where, problems),
        capture: flag(step, "capture", where, problems),
      };
    case "approval":
      return {
        ...base,
        kind: "approval",
        ask: str(step, "ask", where, problems),
      };
    case "notify": {
      const to = step.to;
      return {
        ...base,
        kind: "notify",
        message: str(step, "message", where, problems),
        to: typeof to === "string" && to ? to : "inbox",
      };
    }
  }
}

function parseGuard(node: Node | undefined, problems: string[]) {
  if (node === undefined || node === null) return null;
  if (typeof node !== "object" || Array.isArray(node)) {
    problems.push("guard: expected a block of keys");
    return null;
  }
  const map = node as { [key: string]: Node };
  for (const key of Object.keys(map))
    if (
      ![
        "verify",
        "max_runs",
        "budget_tokens",
        "no_progress",
        "escalate",
      ].includes(key)
    )
      problems.push(`guard: unknown key "${key}"`);
  const guard = {
    verify: typeof map.verify === "string" ? map.verify : "",
    maxRuns: Number(map.max_runs),
    budgetTokens: Number(map.budget_tokens),
    noProgressRuns: Number(map.no_progress),
    escalate: map.escalate as LoopGuard["escalate"],
  };
  const missing = guardProblems(guard);
  for (const problem of missing) problems.push(`guard: ${problem}`);
  return missing.length ? null : guard;
}

// Parses one workflow file. Returns the problems instead of throwing, so a broken file shows up
// in `ocean workflows list` instead of hiding the rest.
export function parseWorkflow(id: string, content: string): WorkflowEntry {
  const problems: string[] = [];
  if (!WORKFLOW_ID.test(id))
    return {
      id,
      workflow: null,
      problems: [`id "${id}" must be lowercase letters, digits, -`],
    };
  const parts = split(content);
  if (!parts)
    return {
      id,
      workflow: null,
      problems: ["the file must start with a --- frontmatter block"],
    };
  let root: { [key: string]: Node } = {};
  try {
    const lines = toLines(parts.front);
    if (lines.length) {
      const [parsed] = parseBlock(lines, 0, lines[0].indent);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error("the frontmatter must be a set of keys");
      root = parsed as { [key: string]: Node };
    }
  } catch (error) {
    return {
      id,
      workflow: null,
      problems: [error instanceof Error ? error.message : String(error)],
    };
  }
  const known = [
    "trigger",
    "profile",
    "enabled",
    "on_fail",
    "retries",
    "guard",
    "steps",
  ];
  for (const key of Object.keys(root))
    if (!known.includes(key)) problems.push(`unknown key "${key}"`);
  const trigger = parseTrigger(root.trigger, problems);
  const profile = str(root, "profile", "workflow", problems);
  const enabled =
    root.enabled === undefined || root.enabled === null
      ? true
      : flag(root, "enabled", "workflow", problems);
  const onFail = root.on_fail ?? "escalate";
  if (typeof onFail !== "string" || !ON_FAIL.includes(onFail as OnFail))
    problems.push(`on_fail: one of ${ON_FAIL.join(", ")}`);
  let retries = 2;
  if (root.retries !== undefined && root.retries !== null) {
    if (
      typeof root.retries === "number" &&
      Number.isInteger(root.retries) &&
      root.retries >= 0 &&
      root.retries <= 10
    )
      retries = root.retries;
    else problems.push("retries: a whole number from 0 to 10");
  }
  const guard = parseGuard(root.guard, problems);
  // A workflow that fires on its own is a recurring agent run: it declares its guard.
  if (trigger.kind !== "manual" && root.guard === undefined)
    problems.push("guard: a workflow with a trigger must declare its guard");
  const steps: WorkflowStep[] = [];
  if (!Array.isArray(root.steps) || root.steps.length === 0)
    problems.push("steps: at least one step");
  else {
    const seen = new Set<string>();
    root.steps.forEach((node, index) => {
      const step = parseStep(node, index, problems);
      if (!step) return;
      if (step.id && seen.has(step.id))
        problems.push(`steps[${index}]: duplicate id "${step.id}"`);
      seen.add(step.id);
      steps.push(step);
    });
  }
  if (problems.length) return { id, workflow: null, problems };
  return {
    id,
    workflow: {
      id,
      trigger,
      profile,
      enabled,
      onFail: onFail as OnFail,
      retries,
      guard,
      steps,
      notes: parts.body.trim(),
    },
    problems: [],
  };
}

export function workflowsDir(): string {
  return oceanPath(SYSTEM_DIR, "workflows");
}

// Every `*.md` in the directory, sorted by id. The file name is the id.
export function loadWorkflows(dir = workflowsDir()): WorkflowEntry[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => {
      const id = path.basename(name, ".md");
      try {
        return parseWorkflow(id, readFileSync(path.join(dir, name), "utf8"));
      } catch (error) {
        return {
          id,
          workflow: null,
          problems: [error instanceof Error ? error.message : String(error)],
        };
      }
    });
}

export function loadWorkflow(
  id: string,
  dir = workflowsDir(),
): WorkflowEntry | null {
  return loadWorkflows(dir).find((entry) => entry.id === id) ?? null;
}

// Sets `enabled:` in the frontmatter and touches nothing else. A file with no `enabled:` line
// gets one right after `trigger:`. Null when the file has no frontmatter block.
export function withEnabled(content: string, enabled: boolean): string | null {
  const lines = content.split("\n");
  if (lines[0]?.replace(/\r$/, "") !== "---") return null;
  const end = lines.findIndex(
    (line, index) => index > 0 && line.replace(/\r$/, "") === "---",
  );
  if (end === -1) return null;
  const cr = lines[0].endsWith("\r") ? "\r" : "";
  const line = `enabled: ${enabled}${cr}`;
  const front = lines.slice(1, end);
  const at = front.findIndex((text) => /^enabled:/.test(text));
  if (at !== -1) front[at] = line;
  else {
    const after = front.findIndex((text) => /^trigger:/.test(text));
    front.splice(after + 1, 0, line);
  }
  return [lines[0], ...front, ...lines.slice(end)].join("\n");
}

// `ocean workflows enable|disable <id>`: false when there is no such file.
export async function setWorkflowEnabled(
  id: string,
  enabled: boolean,
  dir = workflowsDir(),
): Promise<boolean> {
  if (!WORKFLOW_ID.test(id)) return false;
  const file = path.join(dir, `${id}.md`);
  if (!existsSync(file)) return false;
  const next = withEnabled(readFileSync(file, "utf8"), enabled);
  if (next === null)
    throw new Error("the file must start with a --- frontmatter block");
  await atomicWrite(file, next);
  return true;
}
