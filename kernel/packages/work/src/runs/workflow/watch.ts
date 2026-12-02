import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

// T-346 increment 3: file-change triggers. A snapshot is every file under a path with its
// size and modified time; two snapshots differ where a file was added, changed or removed.
// The service takes a snapshot per file trigger on a timer (polling: recursive `fs.watch` is not
// reliable across platforms) and fires the trigger when they differ. The first snapshot is the
// baseline and never fires.

const MAX_FILES = 2000;
const SKIP = new Set(["node_modules", ".git", ".obsidian"]);

export type Snapshot = Map<string, string>;

function collect(root: string, rel: string, into: Snapshot): void {
  if (into.size >= MAX_FILES) return;
  const full = path.join(root, rel);
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(full);
  } catch {
    return;
  }
  if (stat.isFile()) {
    into.set(rel, `${stat.size}:${Math.round(stat.mtimeMs)}`);
    return;
  }
  if (!stat.isDirectory()) return;
  for (const entry of readdirSync(full).sort()) {
    if (entry.startsWith(".") || SKIP.has(entry)) continue;
    collect(root, path.posix.join(rel, entry), into);
  }
}

export function snapshotPath(root: string, rel: string): Snapshot {
  const snapshot: Snapshot = new Map();
  if (existsSync(path.join(root, rel))) collect(root, rel, snapshot);
  return snapshot;
}

// Paths that were added, changed or removed between two snapshots, sorted.
export function diffSnapshots(before: Snapshot, after: Snapshot): string[] {
  const changed = new Set<string>();
  for (const [file, stamp] of after)
    if (before.get(file) !== stamp) changed.add(file);
  for (const file of before.keys()) if (!after.has(file)) changed.add(file);
  return [...changed].sort();
}
