import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { ExtractionLogEntry } from "@ocean/brain/memory/extraction-log.js";
import { localDate } from "@ocean/core/shared/local-date.js";
import { costOf, PRICES_AS_OF, priceFor, type Usage } from "./claude-prices.js";

// `ocean cost` (T-340): what Claude use costs, from the transcripts Claude Code, the Desktop
// Code tab, VS Code and the SDK clients write under ~/.claude/projects. One record per model
// request: a request is written once per content block, so it is counted once, by message id
// and request id. Session capture's own calls run in bridge/state/memory/extract and are
// counted here as "capture"; the extraction log adds what they cannot show (failures, why).

export type SpendKind = "interactive" | "subagent" | "capture";

export type SpendRecord = {
  at: number;
  session: string;
  client: string;
  project: string;
  kind: SpendKind;
  model: string;
  usage: Usage;
  // Everything the model read for this request: fresh input plus cache reads and writes.
  context: number;
  cost: number;
  priced: boolean;
};

const CAPTURE_DIR = /[\\/]state[\\/]memory[\\/]extract$/;

const tokens = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

// One transcript line as a spend record, or null when it is not a model reply, is synthetic,
// or was already counted (`seen` holds message id + request id).
export function parseTranscriptLine(
  line: string,
  seen: Set<string>,
): SpendRecord | null {
  if (!line.includes('"usage"')) return null;
  let entry: Record<string, unknown>;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  const message = entry.message as Record<string, unknown> | undefined;
  const usage = message?.usage as Record<string, unknown> | undefined;
  const model = typeof message?.model === "string" ? message.model : "";
  if (!usage || !model || model.startsWith("<")) return null;
  const at = Date.parse(String(entry.timestamp ?? ""));
  if (Number.isNaN(at)) return null;
  const key = `${message?.id ?? ""}:${entry.requestId ?? ""}`;
  if (key !== ":") {
    if (seen.has(key)) return null;
    seen.add(key);
  }
  const split = usage.cache_creation as Record<string, unknown> | undefined;
  const written = tokens(usage.cache_creation_input_tokens);
  const oneHour = tokens(split?.ephemeral_1h_input_tokens);
  const fiveMinute = split
    ? tokens(split.ephemeral_5m_input_tokens)
    : written - oneHour;
  const counted: Usage = {
    input: tokens(usage.input_tokens),
    output: tokens(usage.output_tokens),
    cacheRead: tokens(usage.cache_read_input_tokens),
    cacheWrite5m: Math.max(0, fiveMinute),
    cacheWrite1h: oneHour,
  };
  const rate = priceFor(model);
  const cwd = typeof entry.cwd === "string" ? entry.cwd : "";
  return {
    at,
    session: typeof entry.sessionId === "string" ? entry.sessionId : "",
    client: typeof entry.entrypoint === "string" ? entry.entrypoint : "unknown",
    project: cwd ? path.basename(cwd) : "unknown",
    kind: CAPTURE_DIR.test(cwd)
      ? "capture"
      : entry.isSidechain === true
        ? "subagent"
        : "interactive",
    model,
    usage: counted,
    context:
      counted.input +
      counted.cacheRead +
      counted.cacheWrite5m +
      counted.cacheWrite1h,
    cost: rate ? costOf(counted, rate) : 0,
    priced: rate !== null,
  };
}

async function transcriptFiles(dir: string, since: number): Promise<string[]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory())
      found.push(...(await transcriptFiles(full, since)));
    else if (entry.name.endsWith(".jsonl")) {
      // A file last written before the window holds nothing in it.
      const info = await stat(full).catch(() => null);
      if (info && info.mtimeMs >= since) found.push(full);
    }
  }
  return found;
}

// Every request in the transcripts under `root` made at or after `since` (epoch ms).
export async function scanTranscripts(
  root: string,
  since: number,
): Promise<SpendRecord[]> {
  const seen = new Set<string>();
  const records: SpendRecord[] = [];
  for (const file of await transcriptFiles(root, since)) {
    const text = await readFile(file, "utf8").catch(() => "");
    for (const line of text.split("\n")) {
      const record = parseTranscriptLine(line, seen);
      if (record && record.at >= since) records.push(record);
    }
  }
  return records.sort((a, b) => a.at - b.at);
}

// The Desktop app's own plan meter: percent of the 5-hour and weekly limits, sampled while it
// is open. It counts everything on the plan, including what no local file shows.
export type MeterSample = { at: number; fiveHour: number; weekly: number };

export function parseMeter(text: string): MeterSample[] {
  let parsed: { samples?: unknown };
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed.samples)) return [];
  const rows = parsed.samples.filter(
    (
      sample,
    ): sample is { t: number; org?: string; u: { fh: number; sd: number } } =>
      typeof sample?.t === "number" &&
      typeof sample?.u?.fh === "number" &&
      typeof sample?.u?.sd === "number",
  );
  // The organization sampled last is the one in use.
  const org = rows.reduce<{ t: number; org?: string } | null>(
    (latest, row) => (!latest || row.t > latest.t ? row : latest),
    null,
  )?.org;
  return rows
    .filter((row) => row.org === org)
    .map((row) => ({ at: row.t, fiveHour: row.u.fh, weekly: row.u.sd }))
    .sort((a, b) => a.at - b.at);
}

// Session capture's calls as spend records, from the tokens each one reported to the
// extraction log (T-340). Its calls stopped leaving transcripts, so the log is the only place
// they show; a call that did leave one (a capture record in `records` while it ran) is
// already counted and skipped. A line from before tokens were logged has no figures to price.
export function captureRecords(
  entries: ExtractionLogEntry[],
  records: SpendRecord[],
): SpendRecord[] {
  const transcribed = records
    .filter((record) => record.kind === "capture")
    .map((record) => record.at);
  const found: SpendRecord[] = [];
  for (const entry of entries) {
    if (entry.outcome === "repeat") continue;
    const reported = [
      entry.input_tokens,
      entry.output_tokens,
      entry.cache_read_tokens,
      entry.cache_write_tokens,
    ];
    if (reported.every((value) => value === undefined)) continue;
    const at = Date.parse(entry.at);
    if (Number.isNaN(at)) continue;
    if (
      transcribed.some(
        (time) => time >= at - entry.ms - 60_000 && time <= at + 60_000,
      )
    )
      continue;
    const usage: Usage = {
      input: tokens(entry.input_tokens),
      output: tokens(entry.output_tokens),
      cacheRead: tokens(entry.cache_read_tokens),
      cacheWrite5m: 0,
      // Claude Code writes its cache for an hour; a write is priced as that.
      cacheWrite1h: tokens(entry.cache_write_tokens),
    };
    const rate = priceFor(entry.model);
    found.push({
      at,
      session: `capture:${entry.session}`,
      client: entry.client,
      project: "session capture",
      kind: "capture",
      model: entry.model,
      usage,
      context: usage.input + usage.cacheRead + usage.cacheWrite1h,
      cost: rate ? costOf(usage, rate) : 0,
      priced: rate !== null,
    });
  }
  return found;
}

export const GROUPS = [
  "day",
  "hour",
  "client",
  "project",
  "model",
  "session",
  "kind",
] as const;
export type GroupBy = (typeof GROUPS)[number];

export type Bucket = {
  key: string;
  requests: number;
  cost: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
};

export type SpendReport = {
  since: string;
  until: string;
  pricesAsOf: string;
  total: Bucket;
  unpricedModels: string[];
  by: GroupBy;
  groups: Bucket[];
  kinds: Bucket[];
  topSessions: Array<Bucket & { project: string; client: string }>;
  longContext: { threshold: number; requests: number; cost: number };
  capture: {
    calls: number;
    ok: number;
    failed: number;
    repeats: number;
    failures: Record<string, number>;
    longestFailureRun: number;
    idleCost: number;
  };
  meter: { latest: MeterSample | null; weeklyRise: number };
  flags: string[];
  notCounted: string;
};

export const LONG_CONTEXT = 100_000;
export const SESSION_FLAG_COST = 15;
export const IDLE_FLAG_COST = 0.5;
export const FAILURE_RUN_FLAG = 5;

const pad = (value: number) => String(value).padStart(2, "0");
const hourOf = (at: number) => pad(new Date(at).getHours());
const dayOf = (at: number) => localDate(new Date(at));

function keyOf(record: SpendRecord, by: GroupBy): string {
  switch (by) {
    case "day":
      return dayOf(record.at);
    case "hour":
      return hourOf(record.at);
    case "client":
      return record.client;
    case "project":
      return record.project;
    case "model":
      return record.model;
    case "session":
      return record.session;
    case "kind":
      return record.kind;
  }
}

const empty = (key: string): Bucket => ({
  key,
  requests: 0,
  cost: 0,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
});

function add(bucket: Bucket, record: SpendRecord): Bucket {
  bucket.requests++;
  bucket.cost += record.cost;
  bucket.input += record.usage.input;
  bucket.output += record.usage.output;
  bucket.cacheRead += record.usage.cacheRead;
  bucket.cacheWrite += record.usage.cacheWrite5m + record.usage.cacheWrite1h;
  return bucket;
}

function bucketsBy(
  records: SpendRecord[],
  key: (record: SpendRecord) => string,
): Map<string, Bucket> {
  const buckets = new Map<string, Bucket>();
  for (const record of records) {
    const name = key(record);
    let bucket = buckets.get(name);
    if (!bucket) {
      bucket = empty(name);
      buckets.set(name, bucket);
    }
    add(bucket, record);
  }
  return buckets;
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};

const dollars = (value: number) => `$${value.toFixed(2)}`;

// The days of the window, oldest first, each with what it cost (a day with no use costs 0).
function dailyCosts(
  records: SpendRecord[],
  since: number,
  now: number,
): Array<[string, number]> {
  const costs = new Map<string, number>();
  for (let at = since; at <= now; at += 86_400_000) costs.set(dayOf(at), 0);
  costs.set(dayOf(now), costs.get(dayOf(now)) ?? 0);
  for (const record of records) {
    const day = dayOf(record.at);
    costs.set(day, (costs.get(day) ?? 0) + record.cost);
  }
  return [...costs].sort(([a], [b]) => a.localeCompare(b));
}

export function summarizeSpend(
  records: SpendRecord[],
  options: {
    now: number;
    days: number;
    by: GroupBy;
    capture?: ExtractionLogEntry[];
    meter?: MeterSample[];
  },
): SpendReport {
  const since = options.now - options.days * 86_400_000;
  const all = [...records, ...captureRecords(options.capture ?? [], records)];
  const inWindow = all.filter(
    (record) => record.at >= since && record.at <= options.now,
  );
  const total = inWindow.reduce(add, empty("total"));
  const byCost = (a: Bucket, b: Bucket) => b.cost - a.cost;
  const groups = [...bucketsBy(inWindow, (r) => keyOf(r, options.by)).values()];
  groups.sort(
    options.by === "day" || options.by === "hour"
      ? (a, b) => a.key.localeCompare(b.key)
      : byCost,
  );

  const sessions = bucketsBy(inWindow, (r) => r.session);
  const firstOf = new Map<string, SpendRecord>();
  for (const record of inWindow)
    if (!firstOf.has(record.session)) firstOf.set(record.session, record);
  const topSessions = [...sessions.values()]
    .sort(byCost)
    .slice(0, 5)
    .map((bucket) => ({
      ...bucket,
      project: firstOf.get(bucket.key)?.project ?? "unknown",
      client: firstOf.get(bucket.key)?.client ?? "unknown",
    }));

  const long = inWindow.filter((record) => record.context > LONG_CONTEXT);

  // An hour with capture calls but no request of his own: the work ran while he was away.
  const activeHours = new Set(
    inWindow
      .filter((record) => record.kind !== "capture")
      .map((record) => `${dayOf(record.at)} ${hourOf(record.at)}`),
  );
  const idleCost = inWindow
    .filter(
      (record) =>
        record.kind === "capture" &&
        !activeHours.has(`${dayOf(record.at)} ${hourOf(record.at)}`),
    )
    .reduce((sum, record) => sum + record.cost, 0);

  const calls = (options.capture ?? [])
    .filter((entry) => {
      const at = Date.parse(entry.at);
      return at >= since && at <= options.now;
    })
    .sort((a, b) => a.at.localeCompare(b.at));
  const failures: Record<string, number> = {};
  let run = 0;
  let longestFailureRun = 0;
  for (const entry of calls) {
    if (entry.outcome === "failed") {
      const reason = entry.reason ?? "no reason logged";
      failures[reason] = (failures[reason] ?? 0) + 1;
      longestFailureRun = Math.max(longestFailureRun, ++run);
    } else if (entry.outcome === "ok") run = 0;
  }

  const samples = (options.meter ?? []).filter(
    (sample) => sample.at >= since && sample.at <= options.now,
  );
  let weeklyRise = 0;
  for (let index = 1; index < samples.length; index++)
    weeklyRise += Math.max(
      0,
      samples[index].weekly - samples[index - 1].weekly,
    );

  const flags: string[] = [];
  const days = dailyCosts(inWindow, since, options.now);
  days.forEach(([day, cost], index) => {
    const before = days.slice(Math.max(0, index - 7), index).map(([, c]) => c);
    if (before.length < 3) return;
    const usual = median(before);
    if (usual > 0 && cost > 2 * usual)
      flags.push(
        `${day} cost ${dollars(cost)}, ${(cost / usual).toFixed(1)}x the median of the ${before.length} days before (${dollars(usual)})`,
      );
  });
  for (const session of topSessions)
    if (session.cost > SESSION_FLAG_COST)
      flags.push(
        `session ${session.key.slice(0, 8)} (${session.project}, ${session.client}) cost ${dollars(session.cost)} over ${session.requests} requests`,
      );
  if (idleCost > IDLE_FLAG_COST)
    flags.push(
      `session capture spent ${dollars(idleCost)} in hours with no session of yours`,
    );
  if (longestFailureRun >= FAILURE_RUN_FLAG)
    flags.push(
      `session capture failed ${longestFailureRun} calls in a row (${Object.entries(
        failures,
      )
        .map(([reason, count]) => `${reason} ${count}`)
        .join(", ")})`,
    );
  const unpricedModels = [
    ...new Set(inWindow.filter((r) => !r.priced).map((r) => r.model)),
  ];
  if (unpricedModels.length)
    flags.push(
      `no price for ${unpricedModels.join(", ")}: counted, not costed; add it to claude-prices.ts`,
    );

  return {
    since: new Date(since).toISOString(),
    until: new Date(options.now).toISOString(),
    pricesAsOf: PRICES_AS_OF,
    total,
    unpricedModels,
    by: options.by,
    groups,
    kinds: [...bucketsBy(inWindow, (r) => r.kind).values()].sort(byCost),
    topSessions,
    longContext: {
      threshold: LONG_CONTEXT,
      requests: long.length,
      cost: long.reduce((sum, record) => sum + record.cost, 0),
    },
    capture: {
      calls: calls.length,
      ok: calls.filter((entry) => entry.outcome === "ok").length,
      failed: calls.filter((entry) => entry.outcome === "failed").length,
      repeats: calls.filter((entry) => entry.outcome === "repeat").length,
      failures,
      longestFailureRun,
      idleCost,
    },
    meter: { latest: samples.at(-1) ?? null, weeklyRise },
    flags,
    notCounted:
      "claude.ai chats, Cowork tasks, scheduled cloud routines and Desktop chats leave no local transcript: the dollar figures leave them out, the plan meter counts them.",
  };
}
