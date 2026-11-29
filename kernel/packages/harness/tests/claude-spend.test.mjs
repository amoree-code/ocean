import assert from "node:assert/strict";
import { mkdir, mkdtemp, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  costOf,
  PRICES_AS_OF,
  priceFor,
} from "../dist/application/spend/claude-prices.js";
import {
  captureRecords,
  parseMeter,
  parseTranscriptLine,
  scanTranscripts,
  summarizeSpend,
} from "../dist/application/spend/claude-spend.js";
import {
  renderSpend,
  runCostCommand,
} from "../dist/interfaces/cli/cost-command.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-11-29T12:00:00Z");

// One assistant line as Claude Code writes it.
function line({
  id = "msg_1",
  requestId = "req_1",
  at = NOW - HOUR,
  model = "claude-opus-5-5",
  session = "s1",
  cwd = "/work/ocean",
  entrypoint = "cli",
  sidechain = false,
  usage = {},
} = {}) {
  return JSON.stringify({
    type: "assistant",
    timestamp: new Date(at).toISOString(),
    sessionId: session,
    cwd,
    entrypoint,
    isSidechain: sidechain,
    requestId,
    message: {
      id,
      model,
      usage: {
        input_tokens: 10,
        output_tokens: 1_000,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        ...usage,
      },
    },
  });
}

function record(overrides = {}) {
  const parsed = parseTranscriptLine(line(overrides), new Set());
  assert.ok(parsed);
  return parsed;
}

test("prices: the most specific model id wins and the table is dated", () => {
  assert.match(PRICES_AS_OF, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(priceFor("claude-opus-5-5").input, 4);
  assert.equal(priceFor("claude-opus-5").input, 5);
  assert.equal(priceFor("claude-sonnet-5-5[1m]").cacheRead, 0.1);
  assert.equal(priceFor("sonnet").output, 10);
  assert.equal(priceFor("gpt-5"), null);
  const opus = priceFor("claude-opus-5-5");
  assert.equal(opus.cacheWrite5m, 5);
  assert.equal(opus.cacheWrite1h, 8);
  // 1M of each: 4 + 20 + 0.2 + 5 + 8
  assert.equal(
    costOf(
      {
        input: 1e6,
        output: 1e6,
        cacheRead: 1e6,
        cacheWrite5m: 1e6,
        cacheWrite1h: 1e6,
      },
      opus,
    ),
    37.2,
  );
});

test("a transcript line: counted once per request, 1-hour writes priced as such", () => {
  const seen = new Set();
  const first = parseTranscriptLine(
    line({
      usage: {
        cache_creation_input_tokens: 1_000_000,
        cache_creation: {
          ephemeral_5m_input_tokens: 0,
          ephemeral_1h_input_tokens: 1_000_000,
        },
      },
    }),
    seen,
  );
  assert.equal(first.usage.cacheWrite1h, 1_000_000);
  assert.equal(first.usage.cacheWrite5m, 0);
  assert.equal(first.cost.toFixed(4), (8 + 0.02 + 0.00004).toFixed(4));
  assert.equal(first.context, 1_000_010);
  // The same request written again for its next content block.
  assert.equal(parseTranscriptLine(line(), seen), null);
  // Without the split, a write is the 5-minute kind.
  const plain = record({
    id: "m2",
    usage: { cache_creation_input_tokens: 1_000_000 },
  });
  assert.equal(plain.usage.cacheWrite5m, 1_000_000);
  assert.equal(
    parseTranscriptLine(line({ model: "<synthetic>" }), new Set()),
    null,
  );
  assert.equal(parseTranscriptLine("{not json", new Set()), null);
  assert.equal(
    parseTranscriptLine('{"type":"user","message":{}}', new Set()),
    null,
  );
});

test("a transcript line: subagent, capture and interactive kinds", () => {
  assert.equal(record().kind, "interactive");
  assert.equal(record().project, "ocean");
  assert.equal(record({ sidechain: true }).kind, "subagent");
  assert.equal(
    record({ cwd: "/srv/ocean/bridge/state/memory/extract" }).kind,
    "capture",
  );
});

test("scan: reads nested transcripts written in the window, once each", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-spend-"));
  const project = path.join(root, "-work-ocean");
  await mkdir(path.join(project, "s1", "subagents"), { recursive: true });
  await writeFile(
    path.join(project, "s1.jsonl"),
    [line(), line(), line({ id: "m2", at: NOW - 30 * DAY })].join("\n"),
  );
  await writeFile(
    path.join(project, "s1", "subagents", "agent-a.jsonl"),
    // The same request copied into the subagent file, and one of its own.
    [line(), line({ id: "m3", sidechain: true })].join("\n"),
  );
  const old = path.join(project, "old.jsonl");
  await writeFile(old, line({ id: "m4" }));
  const stale = (NOW - 40 * DAY) / 1000;
  await utimes(old, stale, stale);
  const records = await scanTranscripts(root, NOW - 7 * DAY);
  assert.deepEqual(records.map((r) => r.kind).sort(), [
    "interactive",
    "subagent",
  ]);
});

test("capture records: priced from the log, skipped when a transcript has them", () => {
  const entry = {
    at: new Date(NOW - 2 * HOUR).toISOString(),
    client: "claude",
    session: "abc",
    model: "sonnet",
    input_chars: 13_000,
    ms: 14_000,
    hash: "h",
    outcome: "ok",
    input_tokens: 2,
    output_tokens: 1_000,
    cache_read_tokens: 0,
    cache_write_tokens: 5_000,
  };
  const [priced] = captureRecords([entry], []);
  assert.equal(priced.kind, "capture");
  // 1,000 out at $10 + 5,000 1-hour writes at $4 + 2 in at $2, per million
  assert.equal(priced.cost.toFixed(6), (0.01 + 0.02 + 0.000004).toFixed(6));
  const transcribed = record({
    at: NOW - 2 * HOUR - 5_000,
    cwd: "/x/state/memory/extract",
  });
  assert.equal(captureRecords([entry], [transcribed]).length, 0);
  assert.equal(
    captureRecords(
      [
        { ...entry, outcome: "repeat" },
        {
          ...entry,
          input_tokens: undefined,
          output_tokens: undefined,
          cache_read_tokens: undefined,
          cache_write_tokens: undefined,
        },
      ],
      [],
    ).length,
    0,
  );
});

test("meter: the organization in use, latest sample last", () => {
  const samples = parseMeter(
    JSON.stringify({
      version: 2,
      samples: [
        { t: 3, org: "b", u: { fh: 10, sd: 30 } },
        { t: 1, org: "b", u: { fh: 5, sd: 20 } },
        { t: 2, org: "a", u: { fh: 99, sd: 99 } },
        { t: 4, org: "b", u: { fh: "x", sd: 1 } },
      ],
    }),
  );
  assert.deepEqual(samples, [
    { at: 1, fiveHour: 5, weekly: 20 },
    { at: 3, fiveHour: 10, weekly: 30 },
  ]);
  assert.deepEqual(parseMeter("not json"), []);
});

test("summary: totals, groups, long context, top sessions, idle capture", () => {
  const big = { cache_read_input_tokens: 200_000 };
  const records = [
    record({ id: "a", at: NOW - HOUR, session: "s1", usage: big }),
    record({ id: "b", at: NOW - 2 * HOUR, session: "s2" }),
    // Capture at 03:00 the day before, with nothing of his own that hour.
    record({
      id: "c",
      at: NOW - DAY - 9 * HOUR,
      session: "cap",
      cwd: "/o/bridge/state/memory/extract",
      model: "claude-sonnet-5-5",
      usage: { output_tokens: 100_000 },
    }),
    record({ id: "old", at: NOW - 30 * DAY }),
  ];
  const report = summarizeSpend(records, { now: NOW, days: 7, by: "session" });
  assert.equal(report.total.requests, 3);
  // Sorted by cost: 100K Sonnet output ($1) beats 200K Opus cache reads ($0.06).
  assert.deepEqual(
    report.groups.map((group) => group.key),
    ["cap", "s1", "s2"],
  );
  assert.equal(report.longContext.requests, 1);
  assert.equal(report.topSessions[1].project, "ocean");
  assert.equal(report.capture.idleCost.toFixed(2), "1.00");
  assert.ok(report.flags.some((flag) => flag.includes("no session of yours")));
  assert.match(report.notCounted, /Cowork/);
  const byDay = summarizeSpend(records, { now: NOW, days: 7, by: "day" });
  assert.deepEqual(
    byDay.groups.map((group) => group.key),
    [...byDay.groups.map((group) => group.key)].sort(),
  );
});

test("summary: flags a spike day, a costly session, a failure run and an unpriced model", () => {
  const records = [];
  for (let day = 6; day >= 1; day--)
    records.push(record({ id: `d${day}`, at: NOW - day * DAY, session: "x" }));
  // Today: 2M output tokens of Opus, $40 in one session.
  records.push(
    record({
      id: "spike",
      at: NOW - HOUR,
      session: "heavy",
      usage: { output_tokens: 2_000_000 },
    }),
  );
  records.push(record({ id: "u", model: "mystery-1", session: "y" }));
  const failed = (minutes) => ({
    at: new Date(NOW - minutes * 60_000).toISOString(),
    client: "claude-desktop",
    session: "s",
    model: "sonnet",
    input_chars: 1,
    ms: 1,
    hash: `h${minutes}`,
    outcome: "failed",
    reason: "timeout",
  });
  const capture = [1, 2, 3, 4, 5].map(failed);
  const report = summarizeSpend(records, {
    now: NOW,
    days: 7,
    by: "day",
    capture,
  });
  const flags = report.flags.join("\n");
  assert.match(flags, /x the median/);
  assert.match(flags, /session heavy/);
  assert.match(flags, /failed 5 calls in a row \(timeout 5\)/);
  assert.match(flags, /no price for mystery-1/);
  assert.deepEqual(report.unpricedModels, ["mystery-1"]);
  assert.deepEqual(report.capture.failures, { timeout: 5 });
});

test("summary: meter rise ignores the weekly reset", () => {
  const report = summarizeSpend([], {
    now: NOW,
    days: 7,
    by: "day",
    meter: [
      { at: NOW - 3 * DAY, fiveHour: 0, weekly: 50 },
      { at: NOW - 2 * DAY, fiveHour: 0, weekly: 80 },
      { at: NOW - DAY, fiveHour: 0, weekly: 5 },
      { at: NOW - HOUR, fiveHour: 40, weekly: 25 },
    ],
  });
  assert.equal(report.meter.weeklyRise, 50);
  assert.equal(report.meter.latest.weekly, 25);
  assert.match(renderSpend(report), /weekly 25%; weekly rose 50 points/);
});

test("ocean cost: reports from the given folders, rejects bad arguments", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-cost-"));
  const projects = path.join(root, "projects", "-w-ocean");
  await mkdir(projects, { recursive: true });
  await writeFile(
    path.join(projects, "s.jsonl"),
    line({ at: Date.now() - HOUR }),
  );
  const saved = { ...process.env };
  process.env.OCEAN_CLAUDE_PROJECTS = path.join(root, "projects");
  process.env.OCEAN_CLAUDE_METER = path.join(root, "missing.json");
  process.env.OCEAN_ROOT = root;
  const printed = [];
  const log = console.log;
  const error = console.error;
  console.log = (text) => printed.push(text);
  console.error = (text) => printed.push(text);
  try {
    await runCostCommand(["--days", "3", "--json"]);
    const report = JSON.parse(printed.at(-1));
    assert.equal(report.total.requests, 1);
    assert.equal(report.meter.latest, null);
    await runCostCommand(["--by", "client"]);
    assert.match(printed.at(-1), /cli {2,}1/);
    assert.equal(process.exitCode, undefined);
    for (const bad of [["--days", "0"], ["--by", "week"], ["--weird"]]) {
      process.exitCode = undefined;
      await runCostCommand(bad);
      assert.equal(process.exitCode, 1, bad.join(" "));
      assert.match(printed.at(-1), /^Usage: ocean cost/);
    }
  } finally {
    console.log = log;
    console.error = error;
    process.exitCode = undefined;
    for (const key of Object.keys(process.env))
      if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
});
