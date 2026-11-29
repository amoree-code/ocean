import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { localDate } from "@ocean/core/shared/local-date.js";
import { oceanPath, SYSTEM_DIR } from "@ocean/core/shared/paths.js";

// One line per extraction model call (T-335), so what session capture costs is visible:
// `ocean sessions cost` sums it per day and week. A transcript stretch already extracted is
// found here by its hash and never sent again; that skip is logged too, at no cost.

export type ExtractionOutcome = "ok" | "failed" | "repeat";

// What a call reported spending (T-340). Absent on older lines and on a client that does not
// report it; the cost summary then falls back to about four characters a token.
export type TokenUsage = {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_tokens?: number;
  cache_write_tokens?: number;
};

export type ExtractionLogEntry = TokenUsage & {
  at: string;
  client: string;
  session: string;
  model: string;
  input_chars: number;
  ms: number;
  hash: string;
  outcome: ExtractionOutcome;
  // Why a call failed (a code, never text): auth, timeout, exit, no-answer or bad-answer.
  reason?: string;
};

export function extractionLogFile(): string {
  return oceanPath(SYSTEM_DIR, "state", "extraction-log.jsonl");
}

const OUTCOMES = new Set<string>(["ok", "failed", "repeat"]);

function isEntry(value: unknown): value is ExtractionLogEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.at === "string" &&
    typeof entry.hash === "string" &&
    typeof entry.input_chars === "number" &&
    typeof entry.ms === "number" &&
    OUTCOMES.has(entry.outcome as string)
  );
}

// Every readable line; a torn or foreign line is skipped, never fatal.
export async function readExtractionLog(): Promise<ExtractionLogEntry[]> {
  let text: string;
  try {
    text = await readFile(extractionLogFile(), "utf8");
  } catch {
    return [];
  }
  const entries: ExtractionLogEntry[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const value: unknown = JSON.parse(line);
      if (isEntry(value)) entries.push(value);
    } catch {
      // skipped
    }
  }
  return entries;
}

export async function appendExtractionLog(
  entry: ExtractionLogEntry,
): Promise<void> {
  const file = extractionLogFile();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await appendFile(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
}

// Whether these exact turns were already extracted with a readable answer.
export async function extractedBefore(hash: string): Promise<boolean> {
  return (await readExtractionLog()).some(
    (entry) => entry.hash === hash && entry.outcome === "ok",
  );
}

export type CostRow = {
  period: string;
  calls: number;
  failed: number;
  repeats: number;
  input_chars: number;
  // Reported input tokens (uncached + cache read + cache write) where the line has them,
  // about four characters a token where it does not.
  est_tokens: number;
  // Reported output tokens; lines without usage add nothing.
  output_tokens: number;
  // Calls whose tokens were reported, not estimated.
  measured: number;
  ms: number;
};

export type CostSummary = { days: CostRow[]; weeks: CostRow[] };

// The Monday that starts the local week a date falls in.
function weekOf(date: Date): string {
  const monday = new Date(date);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return localDate(monday);
}

const emptyRow = (period: string): CostRow => ({
  period,
  calls: 0,
  failed: 0,
  repeats: 0,
  input_chars: 0,
  est_tokens: 0,
  output_tokens: 0,
  measured: 0,
  ms: 0,
});

const n = (value: unknown) => (typeof value === "number" ? value : 0);

// Input tokens a line reported, or null when it reported none.
export function reportedInput(entry: ExtractionLogEntry): number | null {
  if (entry.input_tokens === undefined) return null;
  return (
    n(entry.input_tokens) +
    n(entry.cache_read_tokens) +
    n(entry.cache_write_tokens)
  );
}

function add(row: CostRow, entry: ExtractionLogEntry): void {
  if (entry.outcome === "repeat") {
    row.repeats += 1;
    return;
  }
  row.calls += 1;
  if (entry.outcome === "failed") row.failed += 1;
  row.input_chars += entry.input_chars;
  const reported = reportedInput(entry);
  if (reported === null) row.est_tokens += Math.ceil(entry.input_chars / 4);
  else {
    row.est_tokens += reported;
    row.output_tokens += n(entry.output_tokens);
    row.measured += 1;
  }
  row.ms += entry.ms;
}

// The last `days` local days and `weeks` local weeks, newest first, each listed even when empty.
export function summarizeCost(
  entries: ExtractionLogEntry[],
  options: { now?: Date; days?: number; weeks?: number } = {},
): CostSummary {
  const now = options.now ?? new Date();
  const days = new Map<string, CostRow>();
  for (let i = 0; i < (options.days ?? 7); i++) {
    const day = new Date(now);
    day.setDate(day.getDate() - i);
    days.set(localDate(day), emptyRow(localDate(day)));
  }
  const weeks = new Map<string, CostRow>();
  for (let i = 0; i < (options.weeks ?? 4); i++) {
    const week = new Date(now);
    week.setDate(week.getDate() - 7 * i);
    weeks.set(weekOf(week), emptyRow(weekOf(week)));
  }
  for (const entry of entries) {
    const at = new Date(entry.at);
    if (Number.isNaN(at.getTime())) continue;
    const day = days.get(localDate(at));
    if (day) add(day, entry);
    const week = weeks.get(weekOf(at));
    if (week) add(week, entry);
  }
  return { days: [...days.values()], weeks: [...weeks.values()] };
}
