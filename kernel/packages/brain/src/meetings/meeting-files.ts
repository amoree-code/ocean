import { readdir, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MemoryContractError } from "@ocean/core/domain/mcp/memory-contract.js";
import { parse } from "yaml";

// Meetings (T-355): the Markdown files that `minutes` (silverstein/minutes) writes, read for the
// app's Meetings page. Ocean never writes them.

const SHOWN = 100;
const MEETING_MAX = 1_000_000;
const ID = /^(memos\/)?[^/\\\0.][^/\\\0]*\.md$/;

export type TranscriptLine = { speaker: string; time: string; text: string };

async function meetingsDir(): Promise<string> {
  if (process.env.OCEAN_MEETINGS_DIR) return process.env.OCEAN_MEETINGS_DIR;
  const home = os.homedir();
  const config = await readFile(
    path.join(home, ".config", "minutes", "config.toml"),
    "utf8",
  ).catch(() => "");
  const set = /^\s*output_dir\s*=\s*["'](.+?)["']/m.exec(config)?.[1];
  return set ? set.replace(/^~(?=\/|$)/, home) : path.join(home, "meetings");
}

const list = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.filter((x) => x !== null && typeof x === "object")
    : [];
const text = (value: unknown) =>
  typeof value === "string" || typeof value === "number" ? String(value) : "";

function parts(source: string) {
  const found = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(source);
  let fields: Record<string, unknown> = {};
  if (found)
    try {
      fields = (parse(found[1]) as Record<string, unknown>) ?? {};
    } catch {
      // A broken header still leaves the transcript readable.
    }
  return { fields, body: found ? source.slice(found[0].length) : source };
}

// The three shapes minutes writes: "[0:05] text", "[SPEAKER_1 0:05] text", "**Name**: text".
function transcript(body: string): TranscriptLine[] {
  const section = /^## Transcript\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(body);
  return (section?.[1] ?? "")
    .split(/\r?\n/)
    .map((raw) => raw.trim())
    .filter(Boolean)
    .map((line) => {
      const named = /^\*\*(.+?)\*\*:\s*(.*)$/.exec(line);
      if (named) return { speaker: named[1], time: "", text: named[2] };
      const timed = /^\[(?:([^\]]*?)\s+)?(\d+(?::\d\d)+)\]\s*(.*)$/.exec(line);
      if (timed)
        return { speaker: timed[1] ?? "", time: timed[2], text: timed[3] };
      return { speaker: "", time: "", text: line };
    });
}

async function load(dir: string, id: string) {
  const file = path.join(dir, id);
  const info = await stat(file);
  if (!info.isFile() || info.size > MEETING_MAX) return null;
  const { fields, body } = parts(await readFile(file, "utf8"));
  // minutes keeps restricted meetings away from other tools, and so does this.
  if (fields.sensitivity === "restricted") return null;
  const date = new Date(fields.date as string);
  return {
    id,
    title: text(fields.title) || path.basename(id, ".md"),
    date: (Number.isNaN(date.getTime()) ? info.mtime : date).toISOString(),
    duration: text(fields.duration),
    fields,
    body,
  };
}

export async function listMeetings() {
  const dir = await meetingsDir();
  const ids: string[] = [];
  for (const sub of ["", "memos"]) {
    const names = await readdir(path.join(dir, sub)).catch(() => []);
    for (const name of names) {
      const id = sub ? `${sub}/${name}` : name;
      if (ID.test(id)) ids.push(id);
    }
  }
  const loaded = await Promise.all(
    ids.map((id) => load(dir, id).catch(() => null)),
  );
  const meetings = loaded
    .filter((x) => x !== null)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, SHOWN)
    .map(({ id, title, date, duration }) => ({ id, title, date, duration }));
  return { meetings };
}

export async function readMeeting(id: string) {
  if (!ID.test(id))
    throw new MemoryContractError("OUT_OF_ROOT", "not a meeting");
  const found = await load(await meetingsDir(), id).catch(() => null);
  if (!found) throw new MemoryContractError("MISSING", "meeting not found");
  const { fields, body, ...meta } = found;
  return {
    ...meta,
    transcript: transcript(body),
    decisions: list(fields.decisions)
      .map((d) => text(d.text))
      .filter(Boolean),
    actions: list(fields.action_items)
      .map((a) => ({
        task: text(a.task),
        assignee: text(a.assignee),
        due: text(a.due),
        done: a.status === "done",
      }))
      .filter((a) => a.task),
  };
}
