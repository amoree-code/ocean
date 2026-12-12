import type { Dirent } from "node:fs";
import {
  access,
  mkdir,
  readdir,
  readFile,
  rename,
  rmdir,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import {
  resolveWithin,
  WORKSPACE_PROJECT_ID,
  workspaceTasksRoot,
} from "@ocean/core/shared/paths.js";
import {
  projectArchiveName,
  WORKSPACE_ARCHIVE_NAMESPACE,
} from "@ocean/core/shared/task-reference.js";
import {
  type CommandRunner,
  type VerificationOutcome,
  verifyTask,
} from "./verify-task.js";

export type ArchiveResult = {
  candidates: string[];
  skipped: Array<{ id: string; reason: string }>;
  moved: string[];
  repaired: string[];
};

export type CompletionResult = ArchiveResult & { id: string; state: "done" };

export type ArchiveOptions = {
  cwd?: string;
  run?: CommandRunner;
  /** Tasks whose verification already passed in this completion flow. */
  verified?: ReadonlySet<string>;
  /** Restrict a completion flow to archiving only its own task. */
  only?: ReadonlySet<string>;
};

const field = (source: string, name: string): string =>
  source
    .match(new RegExp(`^${name}:\\s*(.+)$`, "m"))?.[1]
    ?.trim()
    .replace(/^['"]|['"]$/g, "") ?? "";

function setState(source: string, state: string): string {
  return source.replace(/^state:\s*.+$/m, `state: ${state}`);
}

function section(source: string, heading: string): string | undefined {
  const header = new RegExp(`^## ${heading}[ \\t]*\\r?$`, "m").exec(source);
  if (!header) return undefined;
  const start = source.indexOf("\n", header.index) + 1;
  const nextHeading = /^## /m.exec(source.slice(start));
  return source.slice(
    start,
    nextHeading ? start + nextHeading.index : source.length,
  );
}

// The Definition of done's unticked boxes: what is left for someone to confirm.
export function uncheckedCriteria(source: string): string[] {
  return [
    ...(section(source, "Definition of done") ?? "").matchAll(
      /^\s*[-*]\s+\[ \]\s+(.+?)\s*$/gm,
    ),
  ].map((match) => match[1] as string);
}

// Ticks the Definition of done's boxes and no others, so open work elsewhere still blocks.
export function tickCriteria(source: string): string {
  const definition = section(source, "Definition of done");
  if (definition === undefined) return source;
  const ticked = definition.replace(/^(\s*[-*]\s+)\[ \](?=\s)/gm, "$1[x]");
  return source.replace(definition, () => ticked);
}

export function completionIssues(source: string): string[] {
  const issues: string[] = [];
  if (/^\s*-\s+"?\[ \] /m.test(source)) issues.push("unchecked work");
  const blockers = section(source, "Blockers");
  if (blockers === undefined) {
    issues.push("missing Blockers section");
  } else {
    const entries = blockers
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const open = entries.filter((line) => {
      if (/^(?:[-*]\s*)?no blockers?\.?$/i.test(line)) return false;
      if (/^(?:[-*]\s*)?none(?:\s*$|\s*[.,;:!()\-–—])/i.test(line))
        return false;
      const checkbox = line.match(/^[-*]\s+\[([ xX])\]\s+.+$/);
      if (checkbox) return checkbox[1].toLowerCase() !== "x";
      return true;
    });
    if (open.length) issues.push("unresolved blockers");
  }

  const definition = section(source, "Definition of done");
  if (definition === undefined) {
    issues.push("missing Definition of done section");
  } else {
    const criteria = definition
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    if (!criteria.length) {
      issues.push("missing acceptance criteria");
    } else {
      const unchecked = criteria.some((line) => {
        const checkbox = line.match(/^[-*]\s+\[([ xX])\]\s+.+$/);
        if (!checkbox) return true;
        return checkbox[1].toLowerCase() !== "x";
      });
      const malformed = criteria.some(
        (line) => !/^[-*]\s+\[([ xX])\]\s+.+$/.test(line),
      );
      if (malformed) issues.push("acceptance criteria must use checked boxes");
      else if (unchecked) issues.push("unchecked acceptance criteria");
    }
  }
  return issues;
}

export async function completeTask(
  id: string,
  root = workspaceTasksRoot(),
  options: {
    cwd?: string;
    run?: CommandRunner;
    // The verification to gate on; `ocean tasks complete` passes one that also records the
    // verdict on the task and its sessions (T-320).
    verify?: (id: string, root: string) => Promise<VerificationOutcome>;
  } = {},
): Promise<CompletionResult> {
  const taskFile = resolveWithin(root, id, "task.md");
  const source = await readFile(taskFile, "utf8");
  const issues = completionIssues(source);
  if (issues.length)
    throw new Error(`Cannot complete ${id}: ${issues.join("; ")}`);

  const outcome = options.verify
    ? await options.verify(id, root)
    : await verifyTask(id, root, { cwd: options.cwd, run: options.run });
  if (!outcome.passed)
    throw new Error(`Cannot complete ${id}: ${outcome.reason}`);

  // Re-read: a recording verifier has just written the verdict into the file.
  const verifiedSource = await readFile(taskFile, "utf8");
  if (field(verifiedSource, "state") !== "done")
    await writeFile(taskFile, setState(verifiedSource, "done"));
  const archived = await archiveDoneTasks(root, true, {
    cwd: options.cwd,
    run: options.run,
    verified: new Set([id]),
    only: new Set([id]),
  });
  const skipped = archived.skipped.find((entry) => entry.id === id);
  if (skipped) {
    await writeFile(taskFile, verifiedSource, "utf8");
    throw new Error(`Cannot complete ${id}: ${skipped.reason}`);
  }
  return { id, state: "done", ...archived };
}

export async function archiveDoneTasks(
  root = workspaceTasksRoot(),
  apply = false,
  options: ArchiveOptions = {},
): Promise<ArchiveResult> {
  const result: ArchiveResult = {
    candidates: [],
    skipped: [],
    moved: [],
    repaired: [],
  };
  const archiveRoot = resolveWithin(root, "archive");
  const named = new Set<string>();
  let entries: Dirent[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      for (const id of options.only ?? [])
        result.skipped.push({ id, reason: "task not found" });
      return result;
    }
    throw error;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === "archive") continue;
    const sourceDirectory = resolveWithin(root, entry.name);
    const taskFile = resolveWithin(root, entry.name, "task.md");
    try {
      await access(taskFile);
    } catch {
      if (options.only && !options.only.has(entry.name)) continue;
      const archivedDirectory = resolveWithin(
        archiveRoot,
        WORKSPACE_ARCHIVE_NAMESPACE,
        entry.name,
      );
      try {
        await access(path.join(archivedDirectory, "task.md"));
      } catch {
        continue; // not archived
      }
      named.add(entry.name);
      if (!apply) continue;
      for (const artifact of await readdir(sourceDirectory, {
        withFileTypes: true,
      })) {
        const destination = resolveWithin(archivedDirectory, artifact.name);
        try {
          await access(destination);
          result.skipped.push({
            id: entry.name,
            reason: `archive artifact exists: ${artifact.name}`,
          });
          continue;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        await rename(path.join(sourceDirectory, artifact.name), destination);
      }
      try {
        await rmdir(sourceDirectory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOTEMPTY") throw error;
      }
      result.repaired.push(entry.name);
      continue;
    }
    const source = await readFile(taskFile, "utf8");
    const id = field(source, "id") || entry.name;
    const state = field(source, "state");
    if (options.only && !options.only.has(id)) continue;
    if (options.only) named.add(id);
    if (state !== "done" && state !== "cancelled") {
      if (options.only) {
        result.skipped.push({
          id,
          reason: `not archivable: state is ${state || "unknown"}`,
        });
      }
      continue;
    }
    if (state === "done") {
      const issues = completionIssues(source);
      if (issues.length) {
        result.skipped.push({ id, reason: issues.join("; ") });
        continue;
      }
      if (apply && !options.verified?.has(id)) {
        const outcome = await verifyTask(id, root, {
          cwd: options.cwd,
          run: options.run,
        });
        if (!outcome.passed) {
          result.skipped.push({ id, reason: outcome.reason });
          continue;
        }
      }
    }
    if (state === "cancelled" && source.match(/^\s*-\s+"?\[ \] /m)) {
      result.skipped.push({ id, reason: "unchecked work" });
      continue;
    }
    result.candidates.push(id);
    if (!apply) continue;

    const project = field(source, "project") || WORKSPACE_PROJECT_ID;
    const destinationDirectory = resolveWithin(
      archiveRoot,
      projectArchiveName(project),
      id,
    );
    try {
      await access(destinationDirectory);
      result.skipped.push({ id, reason: "archive destination exists" });
      continue;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await mkdir(path.dirname(destinationDirectory), { recursive: true });
    await rename(sourceDirectory, destinationDirectory);
    result.moved.push(id);
  }
  for (const id of options.only ?? []) {
    if (!named.has(id)) result.skipped.push({ id, reason: "task not found" });
  }
  return result;
}
