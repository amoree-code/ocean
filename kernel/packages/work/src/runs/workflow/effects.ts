import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { localDate } from "@ocean/core/shared/local-date.js";
import { INBOX_DIR, oceanPath } from "@ocean/core/shared/paths.js";
import type { WorkflowEffects } from "./execute.js";
import type { FailureEscalation } from "./failure.js";

// The real command and notify effects for a workflow step (the agent effect is `runAgent`,
// wired by the caller). A command is a shell line the owner wrote in the workflow file, run in
// the working directory with a time limit; a notify step leaves a note in the inbox.

const COMMAND_TIMEOUT_MS = 5 * 60_000;

export const runShellCommand: WorkflowEffects["command"] = (run, cwd) =>
  new Promise((resolve) => {
    execFile(
      "sh",
      ["-c", run],
      { cwd, timeout: COMMAND_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        const code =
          error && typeof (error as { code?: unknown }).code === "number"
            ? ((error as { code: number }).code as number)
            : error
              ? 1
              : 0;
        resolve({ exitCode: code, output: `${stdout}${stderr}` });
      },
    );
  });

export const writeInboxNote: WorkflowEffects["notify"] = async (input) => {
  const file = oceanPath(
    INBOX_DIR,
    "workflow-notes",
    `${localDate()}-${input.workflowId}-${input.stepId}.md`,
  );
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(
    file,
    [
      "---",
      "type: workflow-note",
      `workflow: ${input.workflowId}`,
      `step: ${input.stepId}`,
      `date: ${localDate()}`,
      "---",
      "",
      input.message,
      "",
    ].join("\n"),
  );
};

// An agent step's final text, kept as `<date>-<workflow>-<name>-<hhmm>.md` next to the notes.
export const writeWorkflowOutput: WorkflowEffects["save"] = async (input) => {
  const now = new Date();
  const hhmm = `${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`;
  const file = oceanPath(
    INBOX_DIR,
    "workflow-notes",
    `${localDate()}-${input.workflowId}-${input.name}-${hhmm}.md`,
  );
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(
    file,
    [
      "---",
      "type: workflow-note",
      `workflow: ${input.workflowId}`,
      `step: ${input.name}`,
      `date: ${localDate()}`,
      "---",
      "",
      input.text,
      "",
    ].join("\n"),
  );
};

const CAUSE_TEXT: Record<FailureEscalation["cause"], string> = {
  failed: "failed",
  "retries-exhausted": "failed again after every retry",
  repeated:
    "failed the same way twice, so Ocean stopped instead of trying again",
};

// A failed workflow lands on the owner's desk: a note in 00-inbox/escalations/, like a guard
// stop, with the run and the way forward.
export async function writeWorkflowEscalation(
  input: FailureEscalation,
): Promise<void> {
  const file = oceanPath(
    INBOX_DIR,
    "escalations",
    `${localDate()}-workflow-${input.workflowId}-${input.runId.slice(0, 8)}.md`,
  );
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(
    file,
    [
      "---",
      "type: escalation",
      `workflow: ${input.workflowId}`,
      `run: ${input.runId}`,
      `signature: ${input.signature}`,
      `date: ${localDate()}`,
      "---",
      "",
      `# Workflow \`${input.workflowId}\` ${CAUSE_TEXT[input.cause]}`,
      "",
      `Reason: ${input.reason}`,
      "",
      `Tries: ${input.attempts}.`,
      "",
      `Look at it, fix the cause, then \`ocean workflows retry ${input.workflowId} ${input.runId}\`, or leave it.`,
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
}
