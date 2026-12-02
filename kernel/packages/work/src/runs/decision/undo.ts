import { createHash } from "node:crypto";
import { mkdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { atomicWrite } from "@ocean/core/shared/fs-utils.js";
import {
  engineRoot,
  oceanPath,
  oceanRoot,
  SYSTEM_DIR,
} from "@ocean/core/shared/paths.js";
import type { WriteCapture } from "../operations/write-capture.js";
import { findUndoable, type LedgerStore, undoAction } from "./ledger.js";

// T-345 slice 3b: the undo executor. At write time the engine keeps what the operation was
// about to overwrite (or that it created the file) in the local workspace — never in the
// session database, never in the committed kernel. Undo puts the file back, but only if nobody
// changed it since: an undo must not destroy newer work.

type SnapshotFile = {
  actionId: string;
  files: {
    path: string; // relative to the Ocean root
    before: string | null;
    afterHash: string | null; // hash of what the action wrote; null if the file is gone
  }[];
};

const ACTION_ID = /^[A-Za-z0-9-]{8,64}$/;

function snapshotDir(): string {
  return oceanPath(SYSTEM_DIR, "state", "undo");
}

function snapshotPath(actionId: string): string {
  return path.join(snapshotDir(), `${actionId}.json`);
}

const hash = (content: string) =>
  createHash("sha256").update(content).digest("hex");

async function readIfPresent(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

// Inside the workspace and outside the public engine package, the same boundary the writes obey.
function insideWorkspace(absolute: string): boolean {
  const root = path.resolve(oceanRoot());
  const engine = path.resolve(engineRoot());
  const resolved = path.resolve(absolute);
  const inside = (base: string) =>
    resolved === base || resolved.startsWith(`${base}${path.sep}`);
  return inside(root) && !inside(engine);
}

// Called after a successful auto write: pairs each captured pre-image with the hash of what
// the action left on disk, and keeps it under the action id.
export async function saveUndoSnapshot(
  actionId: string,
  captures: WriteCapture[],
): Promise<void> {
  if (!ACTION_ID.test(actionId) || captures.length === 0) return;
  const files: SnapshotFile["files"] = [];
  for (const capture of captures) {
    if (!insideWorkspace(capture.path)) continue;
    const after = await readIfPresent(capture.path);
    files.push({
      path: path.relative(oceanRoot(), capture.path),
      before: capture.before,
      afterHash: after === null ? null : hash(after),
    });
  }
  await mkdir(snapshotDir(), { recursive: true });
  await writeFile(
    snapshotPath(actionId),
    JSON.stringify({ actionId, files } satisfies SnapshotFile),
    { encoding: "utf8", mode: 0o600 },
  );
}

export type UndoOutcome =
  | { ok: true; restored: string[]; removed: string[] }
  | { ok: false; reason: string };

// Checks every file first, then changes any: an undo that cannot finish changes nothing.
async function executeSnapshot(actionId: string): Promise<UndoOutcome> {
  if (!ACTION_ID.test(actionId))
    return { ok: false, reason: "Not a valid action id" };
  const raw = await readIfPresent(snapshotPath(actionId));
  if (raw === null)
    return { ok: false, reason: "No snapshot was kept for this action" };
  let snapshot: SnapshotFile;
  try {
    snapshot = JSON.parse(raw) as SnapshotFile;
  } catch {
    return { ok: false, reason: "The snapshot for this action is unreadable" };
  }
  const plan: { file: string; entry: SnapshotFile["files"][number] }[] = [];
  for (const entry of snapshot.files ?? []) {
    const file = path.resolve(oceanRoot(), entry.path);
    if (!insideWorkspace(file))
      return { ok: false, reason: `Refusing to touch ${entry.path}` };
    const now = await readIfPresent(file);
    const current = now === null ? null : hash(now);
    if (current !== entry.afterHash)
      return {
        ok: false,
        reason: `${entry.path} changed since the action ran; undo would lose newer work`,
      };
    plan.push({ file, entry });
  }
  const restored: string[] = [];
  const removed: string[] = [];
  for (const { file, entry } of plan) {
    if (entry.before === null) {
      await rm(file, { force: true });
      // The create made the folder too; drop it only if it is now empty.
      await rmdir(path.dirname(file)).catch(() => undefined);
      removed.push(entry.path);
    } else {
      await atomicWrite(file, entry.before);
      restored.push(entry.path);
    }
  }
  return { ok: true, restored, removed };
}

// Undo from the owner's request: checks the ledger, carries the plan out, and only then
// records it as undone — a refused undo stays available.
export async function performUndo(
  store: LedgerStore,
  actionId: string,
  by: string,
  now = Date.now(),
): Promise<
  | (UndoOutcome & { ok: true; strategy: string })
  | { ok: false; reason: string; status: "missing" | "refused" }
> {
  const found = findUndoable(store, actionId, now);
  if (!found.ok)
    return {
      ok: false,
      reason: found.reason,
      status: found.reason === "No such action" ? "missing" : "refused",
    };
  if (found.plan.strategy === "revert-command")
    return {
      ok: false,
      reason: "A command has no automatic undo yet",
      status: "refused",
    };
  const outcome = await executeSnapshot(actionId);
  if (!outcome.ok) return { ...outcome, status: "refused" };
  undoAction(store, actionId, by, now);
  return { ...outcome, strategy: found.plan.strategy };
}
