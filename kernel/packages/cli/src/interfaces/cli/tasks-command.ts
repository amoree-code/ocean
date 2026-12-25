import { execFile as execFileCallback } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  enginePath,
  oceanPath,
  projectDir,
  resolveWithin,
  WORKSPACE_PROJECT_ID,
} from "@ocean/core/shared/paths.js";
import {
  canonicalPath,
  readProjectManifest,
} from "@ocean/core/shared/project-manifest.js";
import {
  folderProject,
  projectsWithTasks,
} from "@ocean/core/shared/project-resolution.js";
import { resolveTaskReference } from "@ocean/core/shared/task-reference.js";
import { openSessionStore } from "@ocean/work/sessions/session-store.js";
import {
  archiveDoneTasks,
  completeTask,
} from "@ocean/work/tasks/archive-tasks.js";
import { checkpointTask } from "@ocean/work/tasks/checkpoint-task.js";
import { claimTask, releaseTask } from "@ocean/work/tasks/claim-task.js";
import {
  listTasks,
  listTasksForFolder,
  type ProjectTask,
} from "@ocean/work/tasks/list-tasks.js";
import { newTask } from "@ocean/work/tasks/new-task.js";
import { renumberTasks } from "@ocean/work/tasks/renumber-tasks.js";
import {
  mentionsToken,
  type PrLink,
  type PrState,
  prLinks,
  syncTaskPrs,
  type TaskPrSyncResult,
} from "@ocean/work/tasks/sync-task-prs.js";
import { branchAheadOfBase } from "@ocean/work/tasks/task-git.js";
import { verifyAndRecord } from "@ocean/work/tasks/task-verification.js";
import { verificationReadiness } from "@ocean/work/tasks/verification-readiness.js";
import { taskReviewer } from "../../infrastructure/providers/task-reviewer.js";

const execFile = promisify(execFileCallback);

// Re-exported for existing importers (daily/context commands, tests). The
// implementation and the MCP server both live in the application layer now.
export { listTasks };

// The live task an id-based action works on (resolution rules: resolveTaskReference). The
// action uses the location's own id and project, never the id as typed.
async function liveTask(
  id: string,
  explicitProject: string | undefined,
  cwdProject: string | null,
): Promise<{ owner: string; id: string; root: string }> {
  const location = await resolveTaskReference(id, {
    projectId: explicitProject ?? cwdProject ?? undefined,
    explicit: Boolean(explicitProject),
  });
  if (location.archived) throw new Error(`${location.id} is archived`);
  return {
    owner: location.projectId,
    id: location.id,
    root: resolveWithin(oceanPath(projectDir(location.projectId)), "tasks"),
  };
}

// `tasks verify`, `tasks complete` and `dispatch finish` record their verdict on the task and its
// sessions (T-320). The model review is built only for a task that opted in, so a plain verify never resolves a
// provider.
export function recordedVerification(id: string, root: string) {
  return verifyAndRecord(id, root, {
    openStore: openSessionStore,
    reviewer: taskReviewer,
  });
}

// A linked PR's state, read with the owner's own `gh` login.
async function githubPrState(link: PrLink): Promise<PrState> {
  const { stdout } = await execFile(
    "gh",
    ["pr", "view", link.url, "--json", "state", "--jq", ".state"],
    { timeout: 20_000 },
  );
  const state = stdout.trim();
  if (state === "OPEN" || state === "MERGED" || state === "CLOSED")
    return state;
  throw new Error(`${link.url}: unexpected PR state "${state}"`);
}

// The repos a project is bound to that exist on this machine (its manifest `paths`).
async function projectRepos(project: string): Promise<string[]> {
  const manifest = await readProjectManifest(project).catch(() => null);
  return (manifest?.paths ?? [])
    .map((repo) => canonicalPath(repo))
    .filter((repo) => existsSync(repo));
}

// PRs of the project's repos (any state, newest 100 each) read once per sync, then matched
// against a task's tokens in the PR title or branch.
function prDiscovery(repos: string[]) {
  let listed: Promise<{ url: string; title: string; branch: string }[]> | null =
    null;
  const list = () =>
    (listed ??= (async () => {
      const found: { url: string; title: string; branch: string }[] = [];
      for (const repo of repos) {
        const { stdout } = await execFile(
          "gh",
          [
            "pr",
            "list",
            "--state",
            "all",
            "--limit",
            "100",
            "--json",
            "url,title,headRefName",
          ],
          { cwd: repo, timeout: 30_000 },
        );
        for (const pr of JSON.parse(stdout) as {
          url: string;
          title: string;
          headRefName: string;
        }[])
          found.push({ url: pr.url, title: pr.title, branch: pr.headRefName });
      }
      return found;
    })());
  return async (tokens: string[]): Promise<PrLink[]> =>
    (await list())
      .filter(
        (pr) =>
          mentionsToken(pr.title, tokens) || mentionsToken(pr.branch, tokens),
      )
      .flatMap((pr) => prLinks(pr.url));
}

// `ocean tasks list --pretty`: one aligned row per task, for a person rather than a tool.
function taskTable(tasks: ProjectTask[]): string {
  if (!tasks.length) return "No tasks.\n";
  const rows = [
    ["PROJECT", "ID", "STATE", "TITLE"],
    ...tasks.map((task) => [task.project, task.id, task.state, task.title]),
  ];
  const widths = [0, 1, 2].map((column) =>
    Math.max(...rows.map((row) => row[column].length)),
  );
  return rows
    .map((row) =>
      row
        .map((cell, column) =>
          column < 3 ? cell.padEnd(widths[column]) : cell,
        )
        .join("  ")
        .trimEnd(),
    )
    .join("\n")
    .concat("\n");
}

export async function runTasksCommand(
  action: string,
  args: string[],
): Promise<void> {
  const projectIndex = args.indexOf("--project");
  const explicitProject =
    projectIndex >= 0 ? args[projectIndex + 1] : undefined;
  if (projectIndex >= 0 && !explicitProject)
    throw new Error("--project requires a project id");
  // Without --project, the tasks are the folder's project's (T-256): the cwd decides, and only a
  // folder that is no project falls back to the workspace project.
  const cwdProject = explicitProject
    ? null
    : await folderProject(process.cwd());
  const projectId = explicitProject ?? cwdProject ?? WORKSPACE_PROJECT_ID;
  if (action === "list") {
    const state = args.find(
      (arg, index) =>
        !arg.startsWith("--") &&
        (projectIndex < 0 || index !== projectIndex + 1),
    );
    const found = await listTasksForFolder({
      cwd: process.cwd(),
      project: explicitProject,
      state,
    });
    if (found.note) console.error(found.note);
    if (args.includes("--pretty")) process.stdout.write(taskTable(found.tasks));
    else console.log(JSON.stringify(found.tasks, null, 2));
    return;
  }
  if (action === "new") {
    const title = args.find(
      (arg, index) =>
        !arg.startsWith("--") &&
        (projectIndex < 0 || index !== projectIndex + 1),
    );
    const created = await newTask(projectId, title ?? "");
    console.log(
      JSON.stringify({
        id: created.id,
        project: projectId,
        file: path.relative(oceanPath(), created.file),
      }),
    );
    return;
  }
  if (action === "doctor") {
    // `--all`: every project with tasks, so a clean cwd project never hides another's drift.
    const projects = args.includes("--all")
      ? await projectsWithTasks()
      : [projectId];
    for (const project of projects) {
      const label = projects.length > 1 ? `${project}: ` : "";
      try {
        const result = await execFile(process.execPath, [
          enginePath("scripts", "validate-tasks.mjs"),
          resolveWithin(oceanPath(projectDir(project)), "tasks"),
        ]);
        process.stdout.write(`${label}${result.stdout}`);
      } catch (error) {
        const failure = error as Error & { stdout?: string; stderr?: string };
        if (failure.stdout) process.stdout.write(`${label}${failure.stdout}`);
        if (failure.stderr) process.stderr.write(`${label}${failure.stderr}`);
        process.exitCode = 1;
      }
    }
    return;
  }
  if (action === "index") {
    const tasks = await listTasks(undefined, projectId);
    const body = [
      "# Tasks",
      "",
      "<!-- Generated by `ocean tasks index --write`. Do not edit by hand. -->",
      "",
      "| ID | State | Title | Goal |",
      "|---|---|---|---|",
      ...tasks.map(
        (task) =>
          `| ${task.id} | ${task.state} | ${task.title.replaceAll("|", "\\|")} | ${task.goal.replaceAll("|", "\\|")} |`,
      ),
      "",
    ].join("\n");
    const target = resolveWithin(oceanPath(projectDir(projectId)), "index.md");
    if (args.includes("--write")) {
      await writeFile(target, body, "utf8");
      console.log(`wrote ${path.relative(oceanPath(), target)}`);
    } else process.stdout.write(body);
    return;
  }
  if (action === "checkpoint") {
    const id = args.find((arg) => !arg.startsWith("--"));
    const noteIndex = args.indexOf("--note");
    const nextIndex = args.indexOf("--next");
    if (!id || noteIndex < 0 || !args[noteIndex + 1])
      throw new Error(
        "Usage: ocean tasks checkpoint <id> --note <text> [--next <text>] [--project <id>]",
      );
    const task = await liveTask(id, explicitProject, cwdProject);
    const result = await checkpointTask(task.id, task.root, {
      note: args[noteIndex + 1],
      next: nextIndex >= 0 ? args[nextIndex + 1] : undefined,
    });
    // Advisory: say now if `tasks complete` will not be able to verify this task (T-291).
    // The checkpoint is already written: a failed check is one more warning, never an error.
    const verification = await verificationReadiness(task.id, task.root).catch(
      (error: unknown) => ({
        ready: false,
        warnings: [
          `could not check: ${error instanceof Error ? error.message : String(error)}`,
        ],
      }),
    );
    console.log(
      JSON.stringify({ ...result, project: task.owner, verification }, null, 2),
    );
    if (!verification.ready)
      console.error(
        `warning: ${task.id} verification: ${verification.warnings.join("; ")}`,
      );
    return;
  }
  if (action === "verify") {
    const id = args.find((arg) => !arg.startsWith("--"));
    if (!id) {
      console.error("Usage: ocean tasks verify <id> [--project <id>]");
      process.exitCode = 1;
      return;
    }
    const task = await liveTask(id, explicitProject, cwdProject);
    const outcome = await recordedVerification(task.id, task.root);
    console.log(JSON.stringify(outcome, null, 2));
    if (outcome.recordError)
      console.error(`warning: evidence not recorded: ${outcome.recordError}`);
    if (!outcome.passed) process.exitCode = 1;
    return;
  }
  if (action === "sync") {
    // Task state follows linked GitHub PRs: open → in-qa, all merged → done via the completion
    // gate; a PR that names the task and a branch ahead of its base count too (T-327). Session
    // start runs `--all` in the background. Outside any project there is no project to sync, so
    // it syncs every one, as `tasks list` does there, rather than reporting an empty workspace.
    const projects =
      args.includes("--all") || (!explicitProject && !cwdProject)
        ? await projectsWithTasks()
        : [projectId];
    const apply = !args.includes("--dry-run");
    const report: Record<string, TaskPrSyncResult> = {};
    for (const project of projects) {
      const root = resolveWithin(oceanPath(projectDir(project)), "tasks");
      const repos = await projectRepos(project);
      const outcome = await syncTaskPrs(root, {
        apply,
        fetchPr: githubPrState,
        discoverPrs: repos.length ? prDiscovery(repos) : undefined,
        branchAhead: async (tokens) => {
          for (const repo of repos) {
            const found = await branchAheadOfBase(repo, (branch) =>
              mentionsToken(branch, tokens),
            );
            if (found) return found;
          }
          return null;
        },
        complete: (id, taskRoot) =>
          completeTask(id, taskRoot, { verify: recordedVerification }),
      });
      if (outcome.changed.length || outcome.skipped.length)
        report[project] = outcome;
    }
    // `scanned` names what was looked at, so an empty `projects` reads as "nothing to move", not
    // "nothing looked at".
    console.log(
      JSON.stringify({ apply, scanned: projects, projects: report }, null, 2),
    );
    return;
  }
  if (action === "complete") {
    const id = args[0];
    if (!id) {
      console.error("Usage: ocean tasks complete <id>");
      process.exitCode = 1;
      return;
    }
    if (args.includes("--no-verify")) {
      console.error("Task completion verification cannot be skipped.");
      process.exitCode = 1;
      return;
    }
    try {
      const task = await liveTask(id, explicitProject, cwdProject);
      console.log(
        JSON.stringify(
          await completeTask(task.id, task.root, {
            verify: recordedVerification,
          }),
          null,
          2,
        ),
      );
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
    return;
  }
  if (action === "claim" || action === "release") {
    const id = args[0];
    const flag = (name: string) => {
      const at = args.indexOf(name);
      return at >= 0 ? args[at + 1] : undefined;
    };
    const by = flag("--by");
    if (!id || id.startsWith("--") || (action === "claim" && !by)) {
      console.error(
        "Usage: ocean tasks claim <id> --by <name> [--paths a,b] [--force] [--project <id>] | ocean tasks release <id> [--by <name>] [--force]",
      );
      process.exitCode = 1;
      return;
    }
    try {
      const task = await liveTask(id, explicitProject, cwdProject);
      const force = args.includes("--force");
      const result =
        action === "claim"
          ? await claimTask(task.id, task.root, {
              by: by as string,
              paths: flag("--paths")?.split(",").filter(Boolean),
              force,
            })
          : await releaseTask(task.id, task.root, { by, force });
      console.log(JSON.stringify({ ...result, project: task.owner }, null, 2));
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
    return;
  }
  if (action === "renumber") {
    const prefixIndex = args.indexOf("--prefix");
    const prefix = prefixIndex >= 0 ? args[prefixIndex + 1] : undefined;
    if (!explicitProject || !prefix)
      throw new Error(
        "Usage: ocean tasks renumber --project <id> --prefix <PREFIX> [--write]",
      );
    console.log(
      JSON.stringify(
        await renumberTasks({
          project: explicitProject,
          prefix,
          write: args.includes("--write"),
        }),
        null,
        2,
      ),
    );
    return;
  }
  if (action !== "archive") {
    console.error(
      "Usage: ocean tasks list [state] [--project <id>] [--pretty]|new <title> [--project <id>]|doctor [--all]|index [--write]|checkpoint <id> --note <text> [--next <text>]|verify <id>|complete <id>|sync [--all] [--dry-run]|claim <id> --by <name> [--paths a,b] [--force]|release <id> [--by <name>] [--force]|archive [<id>...] [--apply|--auto]|renumber --project <id> --prefix <PREFIX> [--write]",
    );
    process.exitCode = 1;
    return;
  }
  const apply = args.includes("--apply") || args.includes("--auto");
  const ids = args.filter(
    (arg, index) =>
      !arg.startsWith("-") && (projectIndex < 0 || index !== projectIndex + 1),
  );
  const result = await archiveDoneTasks(
    resolveWithin(oceanPath(projectDir(projectId)), "tasks"),
    apply,
    ids.length ? { only: new Set(ids) } : {},
  );
  console.log(JSON.stringify({ dryRun: !apply, ...result }, null, 2));
  if (apply && result.skipped.length) process.exitCode = 1;
}
