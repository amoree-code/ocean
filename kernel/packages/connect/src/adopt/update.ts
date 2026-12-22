import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import path from "node:path";
import { oceanPath, SYSTEM_DIR } from "@ocean/core/shared/paths.js";
import { type Detection, detectSlot, walkRepo } from "./detect-slot.js";
import { parseGithubUrl } from "./github-url.js";
import { adoptedCopy, assertSlug } from "./register.js";
import {
  type ClonePolicy,
  defaultClonePolicy,
  readHeadSha,
  safeClone,
} from "./safe-clone.js";

// `ocean adopt update` (T-368 PR 3): fetch the repository's current head and, when it moved, show
// what changed and make it the adopted copy. The diff is computed here, in plain file reads, and
// shows paths and sizes only: the text of the change is untrusted repository content and is never
// printed. Nothing is installed here; the installed capability keeps running its approved version
// until the owner approves the new digest.

export type TreeDiff = {
  added: string[];
  removed: string[];
  changed: string[];
  bytesBefore: number;
  bytesAfter: number;
};

const digest = (file: string) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

// Paths only. A file counts as changed when its bytes differ. `walkRepo` skips `.git`,
// dependency folders and symlinks, which is also what a registration copies.
export function treeDiff(before: string, after: string): TreeDiff {
  const index = (root: string) => {
    const walk = walkRepo(root);
    return {
      files: new Map(walk.files.map((file) => [file.rel, file.abs])),
      bytes: walk.bytes,
    };
  };
  const old = index(before);
  const next = index(after);
  const added = [...next.files.keys()].filter((rel) => !old.files.has(rel));
  const removed = [...old.files.keys()].filter((rel) => !next.files.has(rel));
  const changed = [...next.files.keys()].filter((rel) => {
    const was = old.files.get(rel);
    const now = next.files.get(rel);
    return was && now && digest(was) !== digest(now);
  });
  return {
    added: added.sort(),
    removed: removed.sort(),
    changed: changed.sort(),
    bytesBefore: old.bytes,
    bytesAfter: next.bytes,
  };
}

export type RefreshResult =
  | { status: "unchanged"; sha: string }
  | {
      status: "updated";
      from: string;
      to: string;
      diff: TreeDiff;
      slotBefore: Detection["slot"];
      slotAfter: Detection["slot"];
      // Where the replaced copy was kept.
      previousCopy: string;
    };

export const archivedCopy = (slug: string, sha: string) =>
  oceanPath(SYSTEM_DIR, "archive", "adopted", `${slug}-${sha.slice(0, 7)}`);

// Clones the repository again into a staging folder, with the same hardening as the first
// clone. When the head is the same commit nothing changes. Otherwise the old copy is moved into
// the archive (never deleted) and the new one takes its place.
export async function refreshAdoptedCopy(
  slug: string,
  options: { source?: { cloneUrl: string; policy: ClonePolicy } } = {},
): Promise<RefreshResult> {
  assertSlug(slug);
  const copy = adoptedCopy(slug);
  if (!existsSync(copy))
    throw new Error(`${slug} is not adopted: no folder at ${copy}`);
  const [owner, ...rest] = slug.split("__");
  const ref = parseGithubUrl(`https://github.com/${owner}/${rest.join("__")}`);
  const policy = options.source?.policy ?? defaultClonePolicy;
  const from = await readHeadSha(copy, policy);

  const parent = path.dirname(copy);
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(path.join(parent, ".updating-"));
  try {
    const cloneDir = path.join(staging, "repo");
    const { sha: to } = await safeClone(
      options.source?.cloneUrl ?? ref.cloneUrl,
      cloneDir,
      policy,
    );
    if (to === from) return { status: "unchanged", sha: from };
    const diff = treeDiff(copy, cloneDir);
    const slotBefore = detectSlot(copy).slot;
    const slotAfter = detectSlot(cloneDir).slot;
    const previousCopy = archivedCopy(slug, from);
    await mkdir(path.dirname(previousCopy), { recursive: true });
    await rm(previousCopy, { recursive: true, force: true });
    await rename(copy, previousCopy);
    try {
      await rename(cloneDir, copy);
    } catch (error) {
      await rename(previousCopy, copy);
      throw error;
    }
    return {
      status: "updated",
      from,
      to,
      diff,
      slotBefore,
      slotAfter,
      previousCopy,
    };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
