import { readFile } from "node:fs/promises";
import path from "node:path";
import { truncateUtf8 } from "@ocean/core/shared/fs-utils.js";
import {
  oceanPath,
  PERSONAL_DIR,
  projectDir,
} from "@ocean/core/shared/paths.js";

// The project digest: the owner's goals and the project's own memory index, as a bounded block
// for a chat that names a project (a Claude project, no hook, no cwd). Pointers and one-line
// bullets only, never a record's body, so what a chat reads is always the current file — no copy
// to push, none to go stale. Goals come from 02-personal/goals.md, memory from <project>/MEMORY.md.
export const PROJECT_DIGEST_MAX_BYTES = 1_400;
const GOALS_MAX_BYTES = 800;
const LINE_MAX_CHARS = 200;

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

async function readOptional(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

// Top-level bullets of the goals file that sit above its "set aside" section, whole lines only.
function goalLines(text: string): string[] {
  const lines: string[] = [];
  let used = 0;
  // A bullet wrapped over indented lines is one goal.
  const bullets: string[] = [];
  for (const line of withoutFrontmatter(text).split("\n")) {
    if (/^#{2,}\s/.test(line) && bullets.length) break;
    const start = /^[-*]\s+(.+)$/.exec(line);
    if (start) bullets.push(start[1]);
    else if (/^\s+\S/.test(line) && bullets.length)
      bullets[bullets.length - 1] += ` ${line.trim()}`;
  }
  for (const bullet of bullets) {
    const item = `- ${clip(bullet)}`;
    used += Buffer.byteLength(item, "utf8") + 1;
    if (used > GOALS_MAX_BYTES) break;
    lines.push(item);
  }
  return lines;
}

// Index entries of the project's MEMORY.md: its bullet lines under "Index", as written.
function memoryLines(text: string): string[] {
  const body = withoutFrontmatter(text);
  const start = body.search(/^##\s+Index\s*$/m);
  return (
    (start < 0 ? body : body.slice(start))
      .split("\n")
      .map((line) => /^[-*]\s+(.+)$/.exec(line)?.[1])
      // Entries link a record; the layout notes at the top of the file are not memory.
      .filter((item): item is string => Boolean(item?.includes("[")))
      .map((item) => `- ${clip(item)}`)
  );
}

// null when there is nothing to say. Never throws: a chat keeps its bootstrap whatever state the
// workspace is in.
export async function projectDigest(projectId: string): Promise<string | null> {
  try {
    const [goals, memory] = await Promise.all([
      readOptional(oceanPath(PERSONAL_DIR, "goals.md")),
      readOptional(path.join(oceanPath(projectDir(projectId)), "MEMORY.md")),
    ]);
    const parts: string[] = [];
    const goalList = goals ? goalLines(goals) : [];
    if (goalList.length)
      parts.push("Owner goals (02-personal/goals.md):", ...goalList);
    const memoryList = memory ? memoryLines(memory) : [];
    if (memoryList.length)
      parts.push(
        `Project memory (${projectId}; brain_read for a record):`,
        ...memoryList,
      );
    if (!parts.length) return null;
    const text = parts.join("\n");
    return Buffer.byteLength(text, "utf8") > PROJECT_DIGEST_MAX_BYTES
      ? `${truncateUtf8(text, PROJECT_DIGEST_MAX_BYTES - 3).replace(/\n[^\n]*$/, "")}\n…`
      : text;
  } catch {
    return null;
  }
}
