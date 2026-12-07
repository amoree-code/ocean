import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, open, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  atomicWrite,
  safeJsonParse,
  withFileLock,
} from "@ocean/core/shared/fs-utils.js";
import { oceanPath, SYSTEM_DIR } from "@ocean/core/shared/paths.js";

// T-351 (T-341 phase 8): connector calls that failed because the app is not connected, read from
// a client's transcript after the session. Only the toolkit, the profile, the time and the call id
// are kept: never the call's arguments or its answer.

export type ConnectorMiss = {
  toolkit: string;
  profile: string;
  at: string;
  call: string;
};

export type ConnectorSuggestion = {
  toolkit: string;
  count: number;
  profiles: string[];
  last: string;
};

const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const KEEP_MAX = 200;
const TAIL_BYTES = 4 * 1024 * 1024;

export const TOOLKIT = /^[a-z0-9][a-z0-9_-]{0,63}$/;
// Composio words it two ways. The CLI: `toolkit "x"`, quotes possibly JSON-escaped. The MCP
// executor: `toolkit(s) 'x' in this session`.
const NOT_CONNECTED =
  /No active connection found for toolkit(?: \\*"([a-z0-9_-]+)\\*"|\(s\) '([a-z0-9_', -]+)' in this session)/gi;
// A shell line that runs a tool. Reading a file or a log that quotes the error is not a call.
const SHELL_CALL = /(?:^|[;&|(]\s*)composio\s+(?:execute|run|proxy)\b/m;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function isComposioCall(name: unknown, input: unknown): boolean {
  if (typeof name !== "string") return false;
  if (/COMPOSIO_(MULTI_)?EXECUTE/.test(name)) return true;
  const fields = record(
    typeof input === "string" ? safeJsonParse(input) : input,
  );
  const command = fields.command ?? fields.cmd;
  const line = Array.isArray(command) ? command.at(-1) : command;
  return typeof line === "string" && SHELL_CALL.test(line);
}

const resultText = (value: unknown): string =>
  typeof value === "string"
    ? value
    : Array.isArray(value)
      ? value.map((item) => resultText(record(item).text)).join("\n")
      : "";

// Claude Code lists `tool_use` and `tool_result` blocks in messages; Codex keeps `function_call`
// and `function_call_output` response items. Both pair by id.
export function missedCalls(
  lines: string[],
): { toolkit: string; call: string }[] {
  const calls = new Set<string>();
  const found = new Map<string, { toolkit: string; call: string }>();
  const result = (id: unknown, content: unknown) => {
    if (typeof id !== "string" || !calls.has(id)) return;
    for (const match of resultText(content).matchAll(NOT_CONNECTED))
      for (const name of (match[1] ?? match[2]).split(/[', ]+/)) {
        const toolkit = name.toLowerCase();
        if (TOOLKIT.test(toolkit))
          found.set(`${id} ${toolkit}`, { toolkit, call: id });
      }
  };
  const call = (id: unknown, name: unknown, input: unknown) => {
    if (typeof id === "string" && isComposioCall(name, input)) calls.add(id);
  };
  for (const line of lines) {
    const entry = record(line.trim() ? safeJsonParse(line) : null);
    const content = record(entry.message).content;
    for (const block of Array.isArray(content) ? content.map(record) : []) {
      if (block.type === "tool_use") call(block.id, block.name, block.input);
      if (block.type === "tool_result")
        result(block.tool_use_id, block.content);
    }
    const item = record(entry.payload);
    if (item.type === "function_call")
      call(item.call_id, item.name, item.arguments);
    if (item.type === "function_call_output") result(item.call_id, item.output);
  }
  return [...found.values()];
}

export const missesFile = () =>
  oceanPath(SYSTEM_DIR, "state", "connector-misses.json");

export async function readMisses(now = Date.now()): Promise<ConnectorMiss[]> {
  const raw = safeJsonParse(
    await readFile(missesFile(), "utf8").catch(() => ""),
  );
  const list: unknown = record(raw).misses;
  return (Array.isArray(list) ? (list as ConnectorMiss[]) : []).filter(
    (miss) =>
      TOOLKIT.test(miss?.toolkit ?? "") && now - Date.parse(miss.at) < KEEP_MS,
  );
}

async function tail(file: string): Promise<string[]> {
  const handle = await open(file, "r").catch(() => null);
  if (!handle) return [];
  try {
    const { size } = await handle.stat();
    const buffer = Buffer.alloc(Math.min(size, TAIL_BYTES));
    await handle.read(buffer, 0, buffer.length, size - buffer.length);
    return buffer.toString("utf8").split("\n");
  } finally {
    await handle.close();
  }
}

// Reads one transcript and keeps the failed calls not already kept, so running it again after
// PreCompact and SessionEnd counts each call once.
export async function recordMisses(
  transcript: string,
  profile: () => Promise<string>,
  now = new Date(),
): Promise<number> {
  const seen = missedCalls(await tail(transcript));
  if (!seen.length) return 0;
  const name = await profile();
  const file = missesFile();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  return withFileLock(`${file}.lock`, async () => {
    const kept = await readMisses(now.getTime());
    const have = new Set(kept.map((miss) => `${miss.call} ${miss.toolkit}`));
    const fresh = seen
      .filter((miss) => !have.has(`${miss.call} ${miss.toolkit}`))
      .map((miss) => ({ ...miss, profile: name, at: now.toISOString() }));
    if (fresh.length)
      await atomicWrite(
        file,
        `${JSON.stringify({ misses: [...kept, ...fresh].slice(-KEEP_MAX) }, null, 2)}\n`,
      );
    return fresh.length;
  });
}

// Most asked first.
export function suggestionsFrom(
  misses: ConnectorMiss[],
): ConnectorSuggestion[] {
  const by = new Map<string, ConnectorMiss[]>();
  for (const miss of misses)
    by.set(miss.toolkit, [...(by.get(miss.toolkit) ?? []), miss]);
  return [...by]
    .map(([toolkit, list]) => ({
      toolkit,
      count: list.length,
      profiles: [...new Set(list.map((miss) => miss.profile))].sort(),
      last: list.map((miss) => miss.at).sort()[list.length - 1],
    }))
    .sort((a, b) => b.count - a.count || a.toolkit.localeCompare(b.toolkit));
}

// ---- Composio ----

export type Composio = (args: string[]) => Promise<string>;

// The service runs with a short PATH, so the installer's own folders are tried too.
export const composioCli: Composio = (args) => {
  const found = [".local/bin", ".composio"]
    .map((dir) => path.join(os.homedir(), dir, "composio"))
    .find((file) => existsSync(file));
  return new Promise((resolve, reject) => {
    execFile(found ?? "composio", args, { timeout: 15_000 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
  });
};

// true or false from Composio's own account list; undefined when it cannot be asked.
export async function composioConnected(
  toolkit: string,
  composio: Composio = composioCli,
): Promise<boolean | undefined> {
  if (!TOOLKIT.test(toolkit)) return undefined;
  const raw = await composio(["link", toolkit, "--list"]).catch(() => "");
  const items: unknown = record(safeJsonParse(raw)).items;
  if (!Array.isArray(items)) return undefined;
  return items.map(record).some((item) => item.status === "ACTIVE");
}

// Starts a sign-in: Composio opens the provider's page in the browser and keeps the token. The
// link it prints is returned for a browser that did not open.
export async function composioLink(
  toolkit: string,
  composio: Composio = composioCli,
): Promise<string | null> {
  if (!TOOLKIT.test(toolkit)) throw new Error("Invalid toolkit name");
  const output = await composio(["link", toolkit, "--no-wait"]);
  return output.match(/https:\/\/[^\s"'\\]+/)?.[0] ?? null;
}
