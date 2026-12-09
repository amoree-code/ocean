import type { Dirent } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  realpath,
  stat,
  unlink,
} from "node:fs/promises";
import path from "node:path";
import { MemoryContractError } from "@ocean/core/domain/mcp/memory-contract.js";
import { containsKnownSecret } from "@ocean/core/domain/redaction.js";
import { atomicWrite, withFileLock } from "@ocean/core/shared/fs-utils.js";
import {
  isUnderNotes,
  oceanRoot,
  PERSONAL_DIR,
  resolveWithin,
} from "@ocean/core/shared/paths.js";
import { syncMemoryIndexes } from "../memory/index-sync.js";
import {
  appendAudit,
  newId,
  sha256,
  writeDurable,
} from "../memory/memory-audit.js";
import { assertNoLinks, storedCopy } from "../memory/memory-paths.js";

// The owner's vault (T-355): the Markdown notes of the workspace, as the desktop app's Files page
// lists, opens, edits and creates them. This is the owner typing, not an agent saving a fact, so
// it is wider than the memory tools: any note outside the engine and machine state. Every
// replaced version is kept first; a deleted or renamed note keeps a copy in the memory trash.

export const VAULT_FILE_MAX = 200_000;

// What the Obsidian vault does not index either, plus dependencies.
const SKIPPED = new Set(["kernel", "bridge", "node_modules"]);
const LINKS_SHOWN = 10;

const hidden = (name: string) => name.startsWith(".") || SKIPPED.has(name);

// The real folder: a workspace reached through a link is still the workspace.
const vaultRoot = () => realpath(oceanRoot());

async function locate(relative: string) {
  const parts = relative.split("/");
  if (
    relative.includes("\0") ||
    relative.includes("\\") ||
    path.isAbsolute(relative) ||
    parts.some((part) => part === "" || hidden(part))
  )
    throw new MemoryContractError("OUT_OF_ROOT", "path is not in the vault");
  const root = await vaultRoot();
  let file: string;
  try {
    file = resolveWithin(root, ...parts);
  } catch {
    throw new MemoryContractError("OUT_OF_ROOT", "path is not in the vault");
  }
  assertNoLinks(root, file);
  return { root, file };
}

async function locateNote(relative: string) {
  if (!relative.toLowerCase().endsWith(".md"))
    throw new MemoryContractError("INVALID", "a note must be a .md file");
  return locate(relative);
}

async function entries(directory: string): Promise<Dirent[]> {
  try {
    const found = await readdir(directory, { withFileTypes: true });
    return found.filter((entry) => !hidden(entry.name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

const isNote = (entry: Dirent) =>
  entry.isFile() && entry.name.toLowerCase().endsWith(".md");

// One folder: its sub-folders and notes, by name. Links are neither files nor folders here.
export async function listVault(dir: string) {
  const directory = dir ? (await locate(dir)).file : await vaultRoot();
  const found = await entries(directory);
  const names = (keep: (entry: Dirent) => boolean) =>
    found
      .filter(keep)
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
  return {
    dir,
    folders: names((entry) => entry.isDirectory()),
    files: names(isNote),
  };
}

export async function readVaultFile(relative: string) {
  const { file } = await locateNote(relative);
  const info = await stat(file).catch(() => null);
  if (!info?.isFile())
    throw new MemoryContractError("MISSING", `${relative} not found`);
  if (info.size > VAULT_FILE_MAX)
    throw new MemoryContractError("TOO_LARGE", "too large to open here");
  const content = await readFile(file, "utf8");
  return {
    path: relative,
    content,
    sha256: sha256(content),
    updated: info.mtime.toISOString(),
  };
}

// An empty expectedHash creates and refuses an existing file; otherwise it must be the hash that
// was read, so a note changed on disk since is never overwritten.
export async function writeVaultFile(options: {
  path: string;
  content: string;
  expectedHash: string;
  source: string;
}) {
  const { root, file } = await locateNote(options.path);
  const { content, expectedHash } = options;
  if (Buffer.byteLength(content) > VAULT_FILE_MAX)
    throw new MemoryContractError("TOO_LARGE", "too large to save here");
  if (containsKnownSecret(content))
    throw new MemoryContractError(
      "SECRET",
      "this text holds a secret; keep it in the keychain, not in a note",
    );
  const id = newId();
  await mkdir(path.dirname(file), { recursive: true });
  assertNoLinks(root, file);
  const { before, copy } = await withFileLock(file, async () => {
    const current = await readFile(file, "utf8").catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      },
    );
    if (!expectedHash && current !== null)
      throw new MemoryContractError("EXISTS", "a note with this name exists");
    if (expectedHash && (current === null || sha256(current) !== expectedHash))
      throw new MemoryContractError(
        "CONFLICT",
        "the note changed on disk since it was opened",
      );
    let copy: string | undefined;
    if (current !== null) {
      const stored = storedCopy("versions", id, options.path);
      await writeDurable(stored, current);
      copy = path.relative(oceanRoot(), stored).split(path.sep).join("/");
    }
    await atomicWrite(file, content);
    return { before: current, copy };
  });
  await appendAudit({
    id,
    action: before === null ? "create" : "update",
    path: options.path,
    source: options.source,
    origin: "explicit",
    beforeSha: before === null ? null : sha256(before),
    afterSha: sha256(content),
    copy,
  });
  // The memory index lists records, not the owner's notes. The note is already saved, so an
  // index that cannot be rebuilt is `ocean doctor`'s to report, not a failed save.
  if (
    options.path.startsWith(`${PERSONAL_DIR}/`) &&
    !isUnderNotes(options.path)
  )
    await syncMemoryIndexes(true).catch(() => {});
  return { path: options.path, sha256: sha256(content) };
}

// Deletes a note the owner opened (expectedHash must match), keeping a copy in the memory trash.
export async function deleteVaultFile(options: {
  path: string;
  expectedHash: string;
  source: string;
}) {
  const { root, file } = await locateNote(options.path);
  const id = newId();
  assertNoLinks(root, file);
  const { before, copy } = await withFileLock(file, async () => {
    const current = await readFile(file, "utf8").catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      },
    );
    if (current === null)
      throw new MemoryContractError("MISSING", `${options.path} not found`);
    if (sha256(current) !== options.expectedHash)
      throw new MemoryContractError(
        "CONFLICT",
        "the note changed on disk since it was opened",
      );
    const stored = storedCopy("trash", id, options.path);
    await writeDurable(stored, current);
    await unlink(file);
    return {
      before: current,
      copy: path.relative(oceanRoot(), stored).split(path.sep).join("/"),
    };
  });
  await appendAudit({
    id,
    action: "delete",
    path: options.path,
    source: options.source,
    origin: "explicit",
    beforeSha: sha256(before),
    afterSha: null,
    copy,
  });
  if (
    options.path.startsWith(`${PERSONAL_DIR}/`) &&
    !isUnderNotes(options.path)
  )
    await syncMemoryIndexes(true).catch(() => {});
  return { path: options.path, deleted: true, copy };
}

// A rename is a create at the new name and a delete (with its trash copy) at the old one.
export async function moveVaultFile(options: {
  path: string;
  to: string;
  expectedHash: string;
  source: string;
}) {
  const { content } = await readVaultFile(options.path);
  if (sha256(content) !== options.expectedHash)
    throw new MemoryContractError(
      "CONFLICT",
      "the note changed on disk since it was opened",
    );
  const made = await writeVaultFile({
    path: options.to,
    content,
    expectedHash: "",
    source: options.source,
  });
  await deleteVaultFile(options);
  return { path: made.path, sha256: made.sha256, from: options.path };
}

async function notes(directory: string, found: string[] = []) {
  for (const entry of await entries(directory)) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) await notes(full, found);
    else if (isNote(entry)) found.push(full);
  }
  return found;
}

// How often `content` (the note at `from`) points at `target`: [[name]], [[folder/name]] or a
// relative Markdown link.
export function mentions(content: string, from: string, target: string) {
  const bare = target.replace(/\.md$/i, "");
  let count = 0;
  for (const [, link] of content.matchAll(/\[\[([^\]|#\n]+)[^\]\n]*\]\]/g)) {
    const name = link.trim().replace(/\.md$/i, "");
    if (bare === name || bare.endsWith(`/${name}`)) count++;
  }
  for (const [, link] of content.matchAll(
    /\]\(([^)\s#]+\.md)(?:#[^)]*)?\)/gi,
  )) {
    let decoded = link;
    try {
      decoded = decodeURI(link);
    } catch {}
    if (path.posix.join(path.posix.dirname(from), decoded) === target) count++;
  }
  return count;
}

// The notes that link here, most mentions first.
export async function vaultBacklinks(relative: string) {
  await locateNote(relative);
  const root = await vaultRoot();
  const links: { path: string; mentions: number }[] = [];
  for (const file of await notes(root)) {
    const from = path.relative(root, file).split(path.sep).join("/");
    if (from === relative) continue;
    const content = await readFile(file, "utf8").catch(() => "");
    const count = mentions(content, from, relative);
    if (count) links.push({ path: from, mentions: count });
  }
  links.sort((a, b) => b.mentions - a.mentions || a.path.localeCompare(b.path));
  return { links: links.slice(0, LINKS_SHOWN), total: links.length };
}
