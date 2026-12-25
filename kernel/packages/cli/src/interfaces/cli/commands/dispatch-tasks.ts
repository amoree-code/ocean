import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  projectVerify,
  readProjectManifest,
} from "@ocean/core/shared/project-manifest.js";
import { runAgent } from "@ocean/work/runs/run-agent.js";
import { spentTokens } from "@ocean/work/runs/session-tokens.js";
import { finalText } from "@ocean/work/runs/workflow/execute.js";
import { type AgentRole, roleProblems } from "@ocean/work/tasks/agent-roles.js";
import { approveDispatch } from "@ocean/work/tasks/approve-dispatch.js";
import { completeTask } from "@ocean/work/tasks/archive-tasks.js";
import {
  type AgentRun,
  dispatchOnce,
} from "@ocean/work/tasks/dispatch-task.js";
import { finishDispatch } from "@ocean/work/tasks/finish-dispatch.js";
import { dispatchNight } from "@ocean/work/tasks/night-dispatch.js";
import {
  nightProjects,
  projectTasksRoot,
  recordNight,
} from "@ocean/work/tasks/night-projects.js";
import { defaultAgentRuntime } from "../../../composition/runtime.js";
import { recordedVerification } from "../tasks-command.js";

const USAGE =
  "Usage: ocean tasks dispatch once [--project <id>] [--repo <path>] [--reviewer <profile>]\n       ocean tasks dispatch night [--yes] [--all | --project <id> --repo <path>] [--reviewer <profile>]\n       ocean tasks dispatch approve <task-id> [--yes] [--base <branch>] [--project <id>] [--repo <path>]\n       ocean tasks dispatch finish <task-id> [--done] [--project <id>] [--repo <path>]";

// A task marked `assignee: <profile>` + `dispatch: ready` is developed in its own worktree and
// reviewed by a different profile. Nothing is pushed until the owner runs `approve <id> --yes`.
// `night` does that for every ready task whose profile has `autonomy: dispatch`, inside that
// profile's window and night budget; without --yes it only says what would run. `--all` covers
// every project, each in its own repository: the service starts that one.
export async function commandDispatch(args: string[]): Promise<void> {
  const flag = (name: string) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const [action, taskId] = args;
  const all = args.includes("--all");
  if (
    (all && (action !== "night" || flag("--project") || flag("--repo"))) ||
    (action !== "once" &&
      action !== "night" &&
      !((action === "approve" || action === "finish") && taskId))
  ) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  const project = flag("--project") ?? "ocean";
  const run: AgentRun = async ({ profile, cwd, prompt, taskId, maxTokens }) => {
    const sessionId = randomUUID();
    const session = await runAgent(
      {
        sessionId,
        profileName: profile,
        prompt,
        cwd,
        taskId,
        lean: true,
        sandbox: true,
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
  const optionsFor = async (project: string, repo: string) => {
    const manifest = await readProjectManifest(project);
    return {
      checks: manifest ? projectVerify(manifest) : [],
      tasksRoot: projectTasksRoot(project),
      repo,
      worktreesRoot: path.join(
        path.dirname(repo),
        `${path.basename(repo)}-dispatch`,
      ),
      run,
      reviewer: flag("--reviewer"),
      roleProblems: async (name: string, role: AgentRole) =>
        roleProblems(role, await defaultAgentRuntime.loadProfile(name)),
      budgetFor: async (name: string) =>
        (await defaultAgentRuntime.loadProfile(name)).budgetTokens,
    };
  };
  const yes = args.includes("--yes");
  const night = async (project: string, repo: string) =>
    dispatchNight({
      ...(await optionsFor(project, repo)),
      yes,
      loadProfile: defaultAgentRuntime.loadProfile,
    });
  const printNight = (tasks: { held?: string; error?: string }[]) => {
    console.log(JSON.stringify({ tasks }, null, 2));
    if (!yes && tasks.some((task) => !task.held && !task.error))
      console.log("Nothing started. Add --yes to run them.");
  };
  try {
    if (all) {
      const rows = await nightProjects(night);
      if (yes) await recordNight(rows);
      printNight(rows);
      if (rows.some((row) => "error" in row)) process.exitCode = 1;
      return;
    }
    const repo =
      flag("--repo") ??
      execFileSync("git", ["rev-parse", "--show-toplevel"], {
        encoding: "utf8",
      }).trim();
    const tasksRoot = projectTasksRoot(project);
    if (action === "finish") {
      const result = await finishDispatch({
        taskId,
        tasksRoot,
        repo,
        done: args.includes("--done"),
        complete: async (id) => {
          await completeTask(id, tasksRoot, { verify: recordedVerification });
        },
      });
      console.log(JSON.stringify(result, null, 2));
      if (result.unconfirmed)
        console.log(
          "Still open. Check the unconfirmed items, then run finish again with --done.",
        );
      return;
    }
    if (action === "approve") {
      const result = await approveDispatch({
        taskId,
        tasksRoot,
        repo,
        yes,
        base: flag("--base"),
      });
      console.log(JSON.stringify(result, null, 2));
      if (!result.pushed)
        console.log("Nothing pushed. Add --yes to push and open the PR.");
      return;
    }
    if (action === "night") {
      printNight(await night(project, repo));
      return;
    }
    console.log(
      JSON.stringify(
        await dispatchOnce(await optionsFor(project, repo)),
        null,
        2,
      ),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
