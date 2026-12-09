import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  oceanPath,
  PROJECTS_DIR,
  projectSubdir,
  resolveWithin,
} from "@ocean/core/shared/paths.js";
import { runAgent } from "@ocean/work/runs/run-agent.js";
import { spentTokens } from "@ocean/work/runs/session-tokens.js";
import { finalText } from "@ocean/work/runs/workflow/execute.js";
import {
  type AgentRun,
  dispatchOnce,
} from "@ocean/work/tasks/dispatch-task.js";
import { defaultAgentRuntime } from "../../../composition/runtime.js";

const USAGE =
  "Usage: ocean tasks dispatch once [--project <id>] [--repo <path>] [--reviewer <profile>]";

// A task marked `assignee: <profile>` + `dispatch: ready` is developed in its own worktree and
// reviewed by a different profile. Nothing is pushed: the owner approves push and PR.
export async function commandDispatch(args: string[]): Promise<void> {
  const flag = (name: string) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  if (args[0] !== "once") {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  const project = flag("--project") ?? "ocean";
  const repo =
    flag("--repo") ??
    execFileSync("git", ["rev-parse", "--show-toplevel"], {
      encoding: "utf8",
    }).trim();
  const run: AgentRun = async ({ profile, cwd, prompt, taskId, maxTokens }) => {
    const sessionId = randomUUID();
    const session = await runAgent(
      {
        sessionId,
        profileName: profile,
        prompt,
        cwd,
        taskId,
        run: { source: "task", label: `dispatch-${taskId}` },
        // Marking the task ready is the owner's approval for this level-1 run.
        runContract: {
          runId: sessionId,
          sessionId,
          profile,
          workingDirectory: cwd,
          allowedTools: [],
          deniedTools: [],
          stopConditions: [
            "task complete",
            "missing input",
            "budget exhausted",
          ],
          approval: { required: true, approved: true },
          budget: {
            timeoutMs: 20 * 60_000,
            maxAttempts: 1,
            maxOutputBytes: 1_000_000,
            maxTokens,
          },
        },
      },
      defaultAgentRuntime,
    );
    const store = await defaultAgentRuntime.openStore();
    return {
      ok: session.status === "completed",
      text: finalText(store, sessionId),
      tokens: spentTokens(store.listEvents(sessionId)),
    };
  };
  try {
    console.log(
      JSON.stringify(
        await dispatchOnce({
          tasksRoot: resolveWithin(
            oceanPath(PROJECTS_DIR),
            projectSubdir(oceanPath(PROJECTS_DIR), project),
            "tasks",
          ),
          repo,
          worktreesRoot: path.join(
            path.dirname(repo),
            `${path.basename(repo)}-dispatch`,
          ),
          run,
          reviewer: flag("--reviewer"),
          budgetFor: async (name) =>
            (await defaultAgentRuntime.loadProfile(name)).budgetTokens,
        }),
        null,
        2,
      ),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
