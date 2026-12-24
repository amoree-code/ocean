import { execFile } from "node:child_process";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  oceanPath,
  PROJECTS_DIR,
  projectSubdir,
  resolveWithin,
  SYSTEM_DIR,
} from "@ocean/core/shared/paths.js";
import {
  canonicalPath,
  listProjectManifests,
} from "@ocean/core/shared/project-manifest.js";
import { listReadyTasks } from "./dispatch-task.js";
import { NightBusyError, type NightTask } from "./night-dispatch.js";

// The night loop over every project (`ocean tasks dispatch night --all`), which the always-on
// service starts. Each project runs in the repository its project.json names.

export type NightRow = { project: string } & (NightTask | { error: string });

export const projectTasksRoot = (project: string) =>
  resolveWithin(
    oceanPath(PROJECTS_DIR),
    projectSubdir(oceanPath(PROJECTS_DIR), project),
    "tasks",
  );

// Stops where another night loop is running: that one reports what it does.
export async function nightProjects(
  night: (project: string, repo: string) => Promise<NightTask[]>,
): Promise<NightRow[]> {
  const rows: NightRow[] = [];
  for (const { id: project, paths } of await listProjectManifests()) {
    try {
      const ready = await listReadyTasks(projectTasksRoot(project)).catch(
        (error) => {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
          throw error;
        },
      );
      if (!ready.length) continue;
      // Which of two repositories a task is for is not something to guess at night.
      if (paths.length !== 1)
        throw new Error(
          `${project} has ${paths.length} paths; run it with --project ${project} --repo <path>`,
        );
      const { stdout } = await promisify(execFile)(
        "git",
        ["rev-parse", "--show-toplevel"],
        { cwd: canonicalPath(paths[0]) },
      );
      for (const task of await night(project, stdout.trim()))
        rows.push({ project, ...task });
    } catch (error) {
      if (error instanceof NightBusyError) break;
      rows.push({
        project,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return rows;
}

// The service discards its children's output, so what a pass did is kept in
// bridge/state/night-runs.log. A pass that found what the one before it found adds no line.
export async function recordNight(rows: NightRow[]): Promise<void> {
  if (!rows.length) return;
  const file = oceanPath(SYSTEM_DIR, "state", "night-runs.log");
  await mkdir(path.dirname(file), { recursive: true });
  const last = (await readFile(file, "utf8").catch(() => ""))
    .trimEnd()
    .split("\n")
    .at(-1);
  const tasks = JSON.stringify(rows);
  if (last?.endsWith(`"tasks":${tasks}}`)) return;
  await appendFile(
    file,
    `{"at":${JSON.stringify(new Date().toISOString())},"tasks":${tasks}}\n`,
    { mode: 0o600 },
  );
}
