import { realpathSync } from "node:fs";
import path from "node:path";

export type WriteDecision =
  | { behavior: "allow"; updatedInput: Record<string, unknown> }
  | { behavior: "deny"; message: string };

const FILE_WRITERS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const READERS = new Set(["Read", "Grep", "Glob", "LS", "TodoWrite"]);

// A lean read-only run gets the readers and nothing else.
export const READ_MODE_TOOLS = ["Read", "Grep", "Glob"] as const;

// The only built-in tools a write-mode run is given; the guard still checks each call.
export const WRITE_MODE_TOOLS = [...READERS, ...FILE_WRITERS] as const;

// The deepest existing ancestor is resolved, so a symlink inside the worktree that points out
// of it (or a not-yet-created file under one) cannot smuggle a write past the check.
function resolved(target: string): string {
  let probe = path.resolve(target);
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(realpathSync(probe), ...tail.reverse());
    } catch {
      const parent = path.dirname(probe);
      if (parent === probe) return path.resolve(target);
      tail.push(path.basename(probe));
      probe = parent;
    }
  }
}

function isInside(root: string, target: string): boolean {
  const relative = path.relative(resolved(root), resolved(target));
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

// Write mode for a CLI agent: file edits only inside its own worktree, reads anywhere Claude
// Code allows, and nothing else. There is no shell tool, so push, merge and any write outside
// the worktree are refused rather than filtered.
export function worktreeWriteGuard(root: string) {
  return async (
    toolName: string,
    input: Record<string, unknown>,
  ): Promise<WriteDecision> => {
    if (READERS.has(toolName))
      return { behavior: "allow", updatedInput: input };
    if (FILE_WRITERS.has(toolName)) {
      const file = input.file_path ?? input.notebook_path;
      if (typeof file !== "string")
        return { behavior: "deny", message: `${toolName} named no file` };
      const absolute = path.isAbsolute(file) ? file : path.join(root, file);
      return isInside(root, absolute)
        ? { behavior: "allow", updatedInput: input }
        : {
            behavior: "deny",
            message: `${toolName} outside the worktree is not allowed: ${file}`,
          };
    }
    return {
      behavior: "deny",
      message: `${toolName} is not available in worktree write mode`,
    };
  };
}
