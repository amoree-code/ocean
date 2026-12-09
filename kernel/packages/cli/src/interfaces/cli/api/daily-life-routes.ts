import { readFile } from "node:fs/promises";
import {
  deleteMemoryRecord,
  restoreMemory,
} from "@ocean/brain/memory/memory-trash.js";
import {
  listMemoryRecords,
  readMemoryRecord,
  writeMemoryRecord,
} from "@ocean/brain/memory/memory-write.js";
import { MemoryContractError } from "@ocean/core/domain/mcp/memory-contract.js";
import { localDate } from "@ocean/core/shared/local-date.js";
import type { ApiRoute } from "@ocean/services/api/server.js";
import { noteFile, readBlock } from "@ocean/services/day/note.js";

// Daily life (T-352, T-341 phase 10). The day: the morning and evening blocks `ocean rhythm`
// already writes into the daily note, read only, no model. Memory: what Ocean remembers, through
// the same functions as the MCP memory tools, so an edit is versioned and a forgotten record
// goes to the trash and can be put back.

const ok = (body: unknown) => ({ status: 200, body });
const bad = (status: number, error: string) => ({ status, body: { error } });

const SHOWN = 5;
const MORNING = ["Focus", "Coming up", "Open loops", "Waiting on you"];

// A note line as plain words: no checkbox, no link target, no source or origin tail.
const plain = (line: string) =>
  line
    .replace(/^- (\[ \] )?/, "")
    .replace(/\s*_\(from [\d-]+\)_$/, "")
    .replace(/\s*\(\[[^\]]*\]\([^)]*\)\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .slice(0, 160);

// The text under each `##` or `###` heading of a block.
function sections(block: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  let lines: string[] | undefined;
  for (const line of block.split(/\r?\n/)) {
    const heading = /^##+ (.+)$/.exec(line);
    if (heading) {
      lines = [];
      found.set(heading[1].trim(), lines);
    } else if (line.trim()) lines?.push(line.trim());
  }
  return found;
}

export function morningOf(note: string) {
  const block = sections(readBlock(note, "day"));
  const shown = MORNING.map((title) => {
    // A ticked loop is closed, so it is not shown.
    const all = (block.get(title) ?? []).filter((line) =>
      /^- (?!\[[xX]\])/.test(line),
    );
    return { title, items: all.slice(0, SHOWN).map(plain), total: all.length };
  }).filter((section) => section.total);
  return shown.length ? shown : null;
}

export function eveningOf(note: string) {
  const block = readBlock(note, "harvest");
  const summary = (sections(block).get("Day summary") ?? []).join(" ");
  if (!summary) return null;
  const journal = [...block.matchAll(/^### \d\d:\d\d · [^·\n]+ · (.+)$/gm)].map(
    (match) => match[1].slice(0, 90),
  );
  return { summary: summary.slice(0, 300), journal: journal.slice(0, SHOWN) };
}

async function day(now: Date) {
  const date = localDate(now);
  const before = localDate(new Date(now.getTime() - 24 * 60 * 60 * 1000));
  const note = (of: string) => readFile(noteFile(of), "utf8").catch(() => "");
  const today = await note(date);
  const morning = morningOf(today);
  // Until today's account is written, the evening half is yesterday's.
  let evening = eveningOf(today);
  let told = date;
  if (!evening) {
    evening = eveningOf(await note(before));
    told = before;
  }
  return {
    date,
    morning,
    evening: evening ? { date: told, ...evening } : null,
  };
}

const STATUS: Record<string, number> = { MISSING: 404, CONFLICT: 409 };

// A refusal from the memory contract keeps its message; anything else is the server's 500.
async function memory(work: () => Promise<unknown>) {
  try {
    return ok(await work());
  } catch (error) {
    if (!(error instanceof MemoryContractError)) throw error;
    return bad(STATUS[error.code] ?? 400, error.message);
  }
}

const text = (body: unknown, name: string): string => {
  const value = (body as Record<string, unknown> | null | undefined)?.[name];
  return typeof value === "string" ? value : "";
};

const SOURCE = "companion";

export function dailyLifeRoutes(now = () => new Date()): ApiRoute[] {
  return [
    {
      method: "GET",
      path: "/day",
      scope: "read",
      handler: async () => ok(await day(now())),
    },
    {
      method: "GET",
      path: "/memory",
      scope: "read",
      handler: async () => ok({ records: await listMemoryRecords() }),
    },
    {
      method: "GET",
      path: "/memory/record",
      scope: "read",
      handler: ({ query }) =>
        memory(() => readMemoryRecord(query.get("path") ?? "")),
    },
    {
      method: "POST",
      path: "/memory/record",
      scope: "act",
      handler: ({ body }) =>
        memory(() =>
          writeMemoryRecord({
            path: text(body, "path"),
            content: text(body, "content"),
            // An empty hash creates a new record; otherwise it updates the one that was read.
            mode: text(body, "expectedHash") ? "update" : "create",
            expectedHash: text(body, "expectedHash"),
            source: SOURCE,
          }),
        ),
    },
    {
      method: "POST",
      path: "/memory/forget",
      scope: "act",
      handler: ({ body }) => {
        if ((body as { confirmed?: unknown } | undefined)?.confirmed !== true)
          return bad(428, "Confirm to forget this record");
        return memory(() =>
          deleteMemoryRecord({
            path: text(body, "path"),
            expectedHash: text(body, "expectedHash"),
            source: SOURCE,
          }),
        );
      },
    },
    {
      method: "POST",
      path: "/memory/restore",
      scope: "act",
      handler: ({ body }) =>
        memory(() => restoreMemory({ id: text(body, "id"), source: SOURCE })),
    },
  ];
}
