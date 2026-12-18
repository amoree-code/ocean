import { open, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { parseFrontmatter, truncateUtf8 } from "@ocean/core/shared/fs-utils.js";
import { oceanPath, projectDir } from "@ocean/core/shared/paths.js";
import {
  projectGoal,
  readProjectManifest,
} from "@ocean/core/shared/project-manifest.js";

// The project digest: what the project is for and its own memory index, as a bounded block for a
// chat that names a project (a Claude project: no hook, no cwd). Pointers and one-line bullets
// only, never a record's body. It is read from the files on every call, so a chat always gets
// the current goal and memory; there is no copy to push and none to go stale.
// Goal: `goal` in project.json (`ocean project goal`). Memory: <project>/MEMORY.md.
export const PROJECT_DIGEST_MAX_BYTES = 1_400;
const LINE_MAX_CHARS = 160;
const MAX_RECORDS = 8;

const withoutFrontmatter = (text: string) =>
  text.replace(/\r\n/g, "\n").replace(/^---\n[\s\S]*?\n---\n?/, "");

const clip = (text: string) => {
  const flat = text
    .replace(/\[\[[^\]|]*\|([^\]]+)\]\]/g, "$1")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > LINE_MAX_CHARS
    ? `${flat.slice(0, LINE_MAX_CHARS - 1)}…`
    : flat;
};

// The project's memory records, newest change first: every .md file under <project>/memory/, the
// folder being the source of truth (MEMORY.md is a hand-kept index and is often behind). A record
// is named by its frontmatter `description`, else its first heading, else its file name.
type MemoryRecord = { file: string; title: string; mtimeMs: number };

// Only the head of a record is read: its frontmatter and first heading name it, and a memory
// folder can hold hundreds of records.
const HEAD_BYTES = 4_096;
async function readHead(file: string): Promise<string> {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

async function memoryRecords(dir: string): Promise<MemoryRecord[]> {
  const folder = path.join(dir, "memory");
  const names = (await readdir(folder).catch(() => [])).filter((name) =>
    name.endsWith(".md"),
  );
  const records = await Promise.all(
    names.map(async (name): Promise<MemoryRecord | null> => {
      try {
        const file = path.join(folder, name);
        const [text, info] = await Promise.all([readHead(file), stat(file)]);
        const fields = parseFrontmatter(text);
        const heading = /^# (.+)$/m.exec(withoutFrontmatter(text))?.[1];
        const base = name.replace(/\.md$/, "");
        return {
          file: base,
          title: clip(fields.description || heading || base),
          mtimeMs: info.mtimeMs,
        };
      } catch {
        return null;
      }
    }),
  );
  return records
    .filter((record): record is MemoryRecord => record !== null)
    .sort((a, b) => b.mtimeMs - a.mtimeMs || a.file.localeCompare(b.file));
}

// The owner's calendar day (this machine's time zone), not UTC: a record changed at 01:00 local
// time must not read as the day before.
const day = (ms: number) => {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

// null when there is nothing to say. Never throws: a chat keeps its bootstrap whatever state the
// workspace is in.
export async function projectDigest(projectId: string): Promise<string | null> {
  try {
    const dir = oceanPath(projectDir(projectId));
    const [manifest, records] = await Promise.all([
      readProjectManifest(projectId).catch(() => null),
      memoryRecords(dir),
    ]);
    const parts: string[] = [];
    const goal = manifest ? projectGoal(manifest) : "";
    if (goal) parts.push(`Project goal (${projectId}): ${goal}`);
    if (records.length) {
      const shown = records.slice(0, MAX_RECORDS);
      const more =
        records.length > shown.length
          ? `, ${records.length - shown.length} older`
          : "";
      parts.push(
        `Project memory (${projectId}, ${records.length} ${records.length === 1 ? "record" : "records"}, newest ${day(records[0].mtimeMs)}${more}; brain_read memory/<name> for one):`,
        ...shown.map(
          (record) =>
            `- ${record.file} (${day(record.mtimeMs)}) — ${record.title}`,
        ),
      );
    }
    if (!parts.length) return null;
    const text = parts.join("\n");
    return Buffer.byteLength(text, "utf8") > PROJECT_DIGEST_MAX_BYTES
      ? `${truncateUtf8(text, PROJECT_DIGEST_MAX_BYTES - 3).replace(/\n[^\n]*$/, "")}\n…`
      : text;
  } catch {
    return null;
  }
}
