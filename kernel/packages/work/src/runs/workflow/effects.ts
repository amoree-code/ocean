import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { localDate } from "@ocean/core/shared/local-date.js";
import { INBOX_DIR, oceanPath } from "@ocean/core/shared/paths.js";
import type { WorkflowEffects } from "./execute.js";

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
