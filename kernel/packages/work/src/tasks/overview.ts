import type { Dirent } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  oceanPath,
  oceanRoot,
  PROJECTS_DIR,
  projectSubdir,
} from "@ocean/core/shared/paths.js";
import { projectsWithTasks } from "@ocean/core/shared/project-resolution.js";
import { listTasks } from "./list-tasks.js";

// What the Home dashboard shows that no single route held (T-347 S2): every project's tasks,
// the project count and a year of workspace activity. The Obsidian face reads these from the
// vault; the desktop app has no vault, so the local API serves the same numbers.

type OverviewTask = {
  id: string;
  title: string;
  state: string;
  project: string;
  updatedMs: number;
  // The task file, relative to the workspace root, so the app can open it through /vault/file.
  file: string;
};

export type Activity = {
  // 52 weeks of days, oldest first, each 0 (none) to 4 (busiest).
  levels: number[];
  total: number;
  streak: number;
  best: number;
  today: number;
};

export type Overview = {
  // Archived finished tasks, newest first: the board's Done column.
  done: OverviewTask[];
  doneCount: number;
  tasks: OverviewTask[];
  projectCount: number;
  activity: Activity;
};

const DAY_MS = 864e5;
const DAYS = 52 * 7;
const CACHE_MS = 60_000;
// Folders the Obsidian vault does not index (its ignore filters), plus dependencies.
const SKIPPED = new Set(["kernel", "bridge", "node_modules"]);

// Counts one file per creation day over the last DAYS days, today last. Days are local midnights.
export function activityFrom(times: number[], now: number): Activity {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const base = start.getTime();
  const counts = new Array<number>(DAYS).fill(0);
  for (const time of times) {
    const index = DAYS - 1 - Math.floor((base + DAY_MS - time) / DAY_MS);
    if (index >= 0 && index < DAYS) counts[index] = (counts[index] ?? 0) + 1;
  }
  const total = counts.reduce((sum, count) => sum + count, 0);
  const max = Math.max(...counts, 1);
  let streak = 0;
  for (let i = DAYS - 1; i >= 0 && (counts[i] ?? 0) > 0; i--) streak++;
  return {
    levels: counts.map((count) =>
      count === 0 ? 0 : Math.min(4, 1 + Math.floor((count / max) * 3.999)),
    ),
    total,
    streak,
    best: total === 0 ? 0 : max,
    today: counts[DAYS - 1] ?? 0,
  };
}

// Creation time of every Markdown note outside kernel/ and bridge/ (machine state, not writing).
async function noteTimes(dir: string, found: number[] = []): Promise<number[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || SKIPPED.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await noteTimes(full, found);
    else if (entry.isFile() && entry.name.endsWith(".md")) {
      const info = await stat(full).catch(() => null);
      if (info) found.push(info.birthtimeMs);
    }
  }
  return found;
}

let cached: { at: number; root: string; value: Overview } | undefined;

const DONE_SHOWN = 30;

// Finished tasks live in `tasks/archive/`, at whatever depth the project filed them.
async function archivedTasks(
  root: string,
  dir: string,
  project: string,
  depth = 3,
): Promise<OverviewTask[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: OverviewTask[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const full = path.join(dir, entry.name);
    const file = path.join(full, "task.md");
    const source = await readFile(file, "utf8").catch(() => null);
    if (source === null) {
      if (depth > 1)
        found.push(...(await archivedTasks(root, full, project, depth - 1)));
      continue;
    }
    const field = (name: string) =>
      source
        .match(new RegExp(`^${name}: *(.*)$`, "m"))?.[1]
        ?.trim()
        .replace(/^(["'])(.*)\1$/, "$2") ?? "";
    if (field("state") !== "done") continue;
    found.push({
      id: field("id") || entry.name,
      title: field("title") || entry.name,
      state: "done",
      project,
      updatedMs: (await stat(file).catch(() => null))?.mtimeMs ?? 0,
      file: path.relative(root, file).split(path.sep).join("/"),
    });
  }
  return found;
}

// Cached for a minute: walking every note is the slow part and the numbers move by the day.
export async function workspaceOverview(now = Date.now()): Promise<Overview> {
  const root = oceanRoot();
  if (cached && cached.root === root && now - cached.at < CACHE_MS)
    return cached.value;
  const tasks: OverviewTask[] = [];
  const projects = await projectsWithTasks();
  for (const project of projects) {
    const projectsDir = oceanPath(PROJECTS_DIR);
    const folder = path.join(projectsDir, projectSubdir(projectsDir, project));
    for (const task of await listTasks(undefined, project))
      tasks.push({
        id: task.id,
        title: task.title,
        state: task.state || "todo",
        project,
        updatedMs: Date.parse(task.updatedAt) || 0,
        file: path
          .relative(root, path.join(folder, "tasks", task.id, "task.md"))
          .split(path.sep)
          .join("/"),
      });
  }
  const done: OverviewTask[] = [];
  for (const project of projects) {
    const projectsDir = oceanPath(PROJECTS_DIR);
    done.push(
      ...(await archivedTasks(
        root,
        path.join(
          projectsDir,
          projectSubdir(projectsDir, project),
          "tasks",
          "archive",
        ),
        project,
      )),
    );
  }
  done.sort((a, b) => b.updatedMs - a.updatedMs);
  const value: Overview = {
    tasks,
    done: done.slice(0, DONE_SHOWN),
    doneCount: done.length,
    projectCount: new Set(tasks.map((task) => task.project)).size,
    activity: activityFrom(await noteTimes(root), now),
  };
  cached = { at: now, root, value };
  return value;
}
