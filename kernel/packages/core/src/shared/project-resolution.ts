import { execFile } from "node:child_process";
import { type Dirent, existsSync, readFileSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  NO_PROJECT,
  type ProjectDecision,
} from "../domain/sessions/session-identity.js";
import { formatTaskId, LEGACY_PREFIX } from "../domain/tasks/task-id.js";
import {
  listProjectDirs,
  oceanPath,
  oceanRoot,
  projectDir,
  projectFolder,
  WORKSPACE_PROJECT_ID,
} from "./paths.js";
import {
  combineBindings,
  listLegacyBindings,
  type ProjectBinding,
  withProjectsLock,
} from "./project-legacy.js";
import {
  canonicalPath,
  listProjectManifests,
  type ProjectManifest,
  writeManifest,
} from "./project-manifest.js";

// Deterministic, local, metadata-first project resolution: no model call, no network round
// trip. Bindings are a flat JSON registry (same pattern as kernel/bridge/registry/
// providers.json), not a new workspace root.

export type ProjectResolution =
  | {
      status: "bound";
      projectId: string;
      name: string;
      path: string;
      matchedOn: "project-folder" | "git-root" | "cwd" | "path" | "ocean-root";
      confidence: "high";
    }
  | {
      status: "unbound";
      cwd: string;
      gitRoot: string | null;
      confidence: "none";
    }
  | {
      status: "ambiguous";
      cwd: string;
      candidates: ProjectBinding[];
      confidence: "low";
    };

export function projectConfirmationQuestion(
  resolution: ProjectResolution,
): string | null {
  if (resolution.status === "bound") return null;
  if (resolution.status === "ambiguous")
    return "Which Ocean project should this request use? Specify the project name or binding path.";
  return "Which Ocean project should this request use? Provide the project name and path to bind it.";
}

export function findGitRoot(startDir: string): string | null {
  let dir = path.resolve(startDir);
  while (true) {
    if (existsSync(path.join(dir, ".git"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

// A linked worktree (`git worktree add`) has a `.git` file pointing into the main repo's
// `.git/worktrees/<name>`; returns that main repo, or null for a normal repo or a submodule.
function linkedWorktreeMain(gitRoot: string): string | null {
  try {
    const dotGit = path.join(gitRoot, ".git");
    if (!statSync(dotGit).isFile()) return null;
    const pointer = readFileSync(dotGit, "utf8").match(
      /^gitdir:\s*(.+)$/m,
    )?.[1];
    if (!pointer) return null;
    const gitdir = path.resolve(gitRoot, pointer.trim());
    const match = gitdir.match(/^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

// The branch checked out in the repo containing `directory`, from its HEAD file (no git call);
// undefined outside a repo or on a detached HEAD.
export function gitBranch(directory: string): string | undefined {
  const root = findGitRoot(directory);
  if (!root) return undefined;
  try {
    let gitdir = path.join(root, ".git");
    if (statSync(gitdir).isFile()) {
      const pointer = readFileSync(gitdir, "utf8").match(
        /^gitdir:\s*(.+)$/m,
      )?.[1];
      if (!pointer) return undefined;
      gitdir = path.resolve(root, pointer.trim());
    }
    return readFileSync(path.join(gitdir, "HEAD"), "utf8").match(
      /^ref:\s*refs\/heads\/(.+)$/m,
    )?.[1];
  } catch {
    return undefined;
  }
}

// A touched path as a record names it: relative to the repo it sits in, else to the home folder
// (`~/…`), else as given. Forward slashes on every platform.
export function repoRelative(file: string, root: string | null): string {
  const slashed = (value: string) => value.split(path.sep).join("/");
  if (!path.isAbsolute(file)) return slashed(file);
  if (root) {
    const relative = path.relative(root, file);
    if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
      return slashed(relative);
  }
  const home = path.relative(os.homedir(), file);
  if (home && !home.startsWith("..") && !path.isAbsolute(home))
    return `~/${slashed(home)}`;
  return slashed(file);
}

const execFileAsync = promisify(execFile);

// `git status --short` lines for the repo containing `directory`; [] when it is not a repo or
// git fails. --no-optional-locks: sessions share working trees, and a status that refreshes the
// index would take index.lock and fail another session's concurrent add/commit (T-257).
export async function gitChangedFiles(
  directory: string,
  timeout = 1_000,
): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["--no-optional-locks", "-C", directory, "status", "--short"],
      { timeout, maxBuffer: 1024 * 1024 },
    );
    return stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export async function listProjectBindings(): Promise<ProjectBinding[]> {
  return combineBindings(
    await listProjectManifests(),
    await listLegacyBindings(),
  );
}

export async function knownTaskPrefixes(): Promise<string[]> {
  const prefixes = (await listProjectManifests()).flatMap((manifest) =>
    manifest.prefix ? [manifest.prefix] : [],
  );
  return [LEGACY_PREFIX, ...new Set(prefixes)];
}

// The project that owns a non-legacy prefix; null for T (the caller's own project) or a prefix
// nobody uses. Two manifests claiming one prefix is a configuration error, never a guess.
export async function projectForPrefix(prefix: string): Promise<string | null> {
  if (prefix === LEGACY_PREFIX) return null;
  const owners = (await listProjectManifests())
    .filter((manifest) => manifest.prefix === prefix)
    .map((manifest) => manifest.id);
  if (owners.length > 1)
    throw new Error(
      `prefix ${prefix} is claimed by ${owners.join(", ")}; fix project.json`,
    );
  return owners[0] ?? null;
}

const TASK_NUMBER_SCAN_DEPTH = 2;

// Highest <prefix>-<n> folder under every project's tasks/, live and archived. Archives are
// tasks/archive/<namespace>/<id> (or flat archive/<id>), so descend archive/ two levels.
// Every project is scanned because the legacy T sequence was shared by all of them.
export async function highestTaskNumber(prefix: string): Promise<number> {
  const pattern = new RegExp(`^${prefix}-(\\d+)$`);
  let highest = 0;
  const visit = async (directory: string, depth: number): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const match = pattern.exec(entry.name);
      if (match) highest = Math.max(highest, Number(match[1]));
      else if (
        depth < TASK_NUMBER_SCAN_DEPTH &&
        (depth > 0 || entry.name === "archive")
      )
        await visit(path.join(directory, entry.name), depth + 1);
    }
  };
  for (const { dir } of listProjectDirs())
    await visit(oceanPath(dir, "tasks"), 0);
  return highest;
}

async function nextTaskNumber(
  projectId: string,
): Promise<{ prefix: string; number: number; manifest?: ProjectManifest }> {
  const folder = projectFolder(projectId);
  const manifests = await listProjectManifests();
  const manifest = manifests.find((candidate) => candidate.id === folder);
  const prefix = manifest?.prefix ?? LEGACY_PREFIX;
  // T is one namespace shared by every project without a prefix: each honours the highest
  // counter among them, so numbers a renumber moved out of the scan are never reissued.
  const floor =
    prefix === LEGACY_PREFIX
      ? Math.max(
          1,
          ...manifests
            .filter((candidate) => !candidate.prefix)
            .map((candidate) => candidate.nextTask ?? 1),
        )
      : (manifest?.nextTask ?? 1);
  const number = Math.max(floor, (await highestTaskNumber(prefix)) + 1);
  return { prefix, number, manifest };
}

// The id the next task of this project would get. A prediction only: another writer may take
// it before the caller writes, so a write goes through withNextTaskId.
export async function peekNextTaskId(projectId: string): Promise<string> {
  return withProjectsLock(async () => {
    const next = await nextTaskNumber(projectId);
    return formatTaskId(next.prefix, next.number);
  });
}

// Issues the next id and runs the write under the projects lock, so two creators never get one
// id. The counter advances only when the write succeeded; a refused write consumes nothing.
export async function withNextTaskId<T extends { ok: boolean }>(
  projectId: string,
  run: (id: string) => Promise<T>,
): Promise<T> {
  return withProjectsLock(async () => {
    const next = await nextTaskNumber(projectId);
    const result = await run(formatTaskId(next.prefix, next.number));
    if (result.ok && next.manifest)
      await writeManifest({ ...next.manifest, nextTask: next.number + 1 });
    return result;
  });
}

// The project whose own folder (04-projects/<category>/<id>/, or a flat 04-projects/<id>/)
// holds the cwd, when that folder has a project.json (T-331). Without this a session started in
// a project folder resolved to the workspace project through the ocean root.
function projectFolderMatch(
  cwd: string,
  manifests: ProjectManifest[],
): { manifest: ProjectManifest; folder: string } | null {
  for (const manifest of manifests) {
    const folder = canonicalPath(oceanPath(projectDir(manifest.id)));
    if (cwd === folder || cwd.startsWith(`${folder}${path.sep}`))
      return { manifest, folder };
  }
  return null;
}

// Resolves the active Ocean project from a working directory: no terminal-in-Ocean
// requirement. Match order is the project's own folder (unless a bound path is deeper), git
// root, then the exact cwd, then (as a last resort) whether the path is inside the Ocean
// workspace root itself, which is always the workspace project.
export async function resolveProject(cwd: string): Promise<ProjectResolution> {
  const resolvedCwd = canonicalPath(cwd);
  const gitRoot = findGitRoot(resolvedCwd);
  const manifests = await listProjectManifests();
  const bindings = combineBindings(manifests, await listLegacyBindings());
  const inFolder = projectFolderMatch(resolvedCwd, manifests);

  const containing = bindings
    .filter((binding) => {
      const bound = path.resolve(binding.path);
      return (
        resolvedCwd === bound || resolvedCwd.startsWith(`${bound}${path.sep}`)
      );
    })
    .sort((a, b) => path.resolve(b.path).length - path.resolve(a.path).length);
  if (
    inFolder &&
    (!containing.length ||
      path.resolve(containing[0].path).length <= inFolder.folder.length)
  )
    return {
      status: "bound",
      projectId: inFolder.manifest.id,
      name: inFolder.manifest.name,
      path: inFolder.folder,
      matchedOn: "project-folder",
      confidence: "high",
    };
  if (
    containing.length &&
    (!containing[1] ||
      path.resolve(containing[0].path).length >
        path.resolve(containing[1].path).length)
  ) {
    const binding = containing[0];
    return {
      status: "bound",
      projectId: binding.id,
      name: binding.name,
      path: binding.path,
      matchedOn: path.resolve(binding.path) === resolvedCwd ? "cwd" : "path",
      confidence: "high",
    };
  }
  if (containing.length > 1)
    return {
      status: "ambiguous",
      cwd: resolvedCwd,
      candidates: containing,
      confidence: "low",
    };

  const gitRootMatch = gitRoot
    ? bindings.filter((binding) => path.resolve(binding.path) === gitRoot)
    : [];
  if (gitRootMatch.length === 1) {
    return {
      status: "bound",
      projectId: gitRootMatch[0].id,
      name: gitRootMatch[0].name,
      path: gitRootMatch[0].path,
      matchedOn: "git-root",
      confidence: "high",
    };
  }
  if (gitRootMatch.length > 1) {
    return {
      status: "ambiguous",
      cwd: resolvedCwd,
      candidates: gitRootMatch,
      confidence: "low",
    };
  }

  // A worktree beside its repo (house convention: <repo>-worktrees/<slug>) is that repo's project.
  const main = gitRoot ? linkedWorktreeMain(gitRoot) : null;
  if (main && main !== gitRoot) {
    const viaMain = await resolveProject(main);
    if (viaMain.status === "bound") return viaMain;
  }

  const root = canonicalPath(oceanRoot());
  const isFilesystemRoot = root === path.parse(root).root;
  if (
    resolvedCwd === root ||
    isFilesystemRoot ||
    resolvedCwd.startsWith(`${root}${path.sep}`)
  ) {
    return {
      status: "bound",
      projectId: WORKSPACE_PROJECT_ID,
      name: "Ocean",
      path: root,
      matchedOn: "ocean-root",
      confidence: "high",
    };
  }

  return { status: "unbound", cwd: resolvedCwd, gitRoot, confidence: "none" };
}

// Project folders under 04-projects that hold a tasks/ directory, sorted.
export async function projectsWithTasks(): Promise<string[]> {
  const projects: string[] = [];
  for (const { id, dir } of listProjectDirs()) {
    try {
      await readdir(oceanPath(dir, "tasks"));
      projects.push(id);
    } catch {
      /* no tasks/ here */
    }
  }
  return [...new Set(projects)].sort();
}

// How a resolution decided the project, for the session's identity (T-331). An unbound or
// ambiguous folder decides nothing.
export function projectDecision(
  resolution: ProjectResolution,
): ProjectDecision {
  if (resolution.status !== "bound") return NO_PROJECT;
  const how =
    resolution.matchedOn === "project-folder" ||
    resolution.matchedOn === "git-root"
      ? resolution.matchedOn
      : "path";
  return { projectId: resolution.projectId, how, confidence: "high" };
}

// The project a folder belongs to, or null when it belongs to none. A registry that cannot be
// read throws: no guessing which project a folder is.
export async function folderProject(cwd: string): Promise<string | null> {
  const resolution = await resolveProject(cwd);
  return resolution.status === "bound" ? resolution.projectId : null;
}
