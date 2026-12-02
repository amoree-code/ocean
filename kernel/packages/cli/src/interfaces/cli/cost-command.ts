import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { readExtractionLog } from "@ocean/brain/memory/extraction-log.js";
import {
  type Bucket,
  GROUPS,
  type GroupBy,
  parseMeter,
  type SpendReport,
  scanTranscripts,
  summarizeSpend,
} from "../../application/spend/claude-spend.js";
import {
  checkSpendCaps,
  spendCapStatus,
} from "../../application/spend/spend-caps.js";
import { transcriptsRoot } from "../../application/spend/spend-sources.js";
import { defaultNotify } from "../../composition/notify.js";

const usage =
  "Usage: ocean cost [--days N] [--by day|hour|client|project|model|session|kind] [--json] | ocean cost --caps [--json]";

// Where the Desktop app keeps its plan meter; can be moved for a test or another machine.
const meterFile = () =>
  process.env.OCEAN_CLAUDE_METER ??
  path.join(
    homedir(),
    "Library",
    "Application Support",
    "Claude",
    "plan-usage-history.json",
  );

const money = (value: number) => `$${value.toFixed(2)}`;
const share = (part: number, whole: number) =>
  whole > 0 ? `${Math.round((part / whole) * 100)}%` : "0%";
const scaled = (value: number, unit: number, suffix: string) =>
  `${(value / unit).toFixed(1).replace(/\.0$/, "")}${suffix}`;
const compact = (value: number) =>
  value >= 1_000_000
    ? scaled(value, 1_000_000, "M")
    : value >= 1_000
      ? scaled(value, 1_000, "K")
      : String(value);

function table(header: string, rows: Bucket[], total: number): string[] {
  const head = [header, "requests", "cost", "share", "out tokens"];
  const lines = rows.map((row) => [
    row.key,
    row.requests.toLocaleString("en-US"),
    money(row.cost),
    share(row.cost, total),
    compact(row.output),
  ]);
  const widths = head.map((cell, column) =>
    Math.max(cell.length, ...lines.map((line) => line[column].length)),
  );
  const render = (cells: string[]) =>
    `  ${cells
      .map((cell, column) =>
        column === 0
          ? cell.padEnd(widths[column])
          : cell.padStart(widths[column]),
      )
      .join("  ")}`;
  return [render(head), ...lines.map(render)];
}

export function renderSpend(report: SpendReport): string {
  const { total } = report;
  const lines = [
    `Claude use ${report.since.slice(0, 10)} .. ${report.until.slice(0, 10)}, at API list price (prices as of ${report.pricesAsOf}; a subscription is not billed this way)`,
    `Total ${money(total.cost)} over ${total.requests.toLocaleString("en-US")} requests: input ${compact(total.input)}, cache read ${compact(total.cacheRead)}, cache write ${compact(total.cacheWrite)}, output ${compact(total.output)} tokens`,
    `By kind: ${report.kinds.map((kind) => `${kind.key} ${money(kind.cost)} (${share(kind.cost, total.cost)})`).join(", ") || "none"}`,
    `Above ${compact(report.longContext.threshold)} tokens of context: ${share(report.longContext.requests, total.requests)} of requests, ${share(report.longContext.cost, total.cost)} of cost`,
    "",
    ...table(report.by, report.groups, total.cost),
  ];
  if (report.topSessions.length) {
    lines.push("", "Top sessions:");
    for (const session of report.topSessions)
      lines.push(
        `  ${money(session.cost).padStart(8)}  ${session.key.slice(0, 8)}  ${session.project}  ${session.client}  ${session.requests} requests`,
      );
  }
  const { capture } = report;
  const reasons = Object.entries(capture.failures)
    .map(([reason, count]) => `${reason} ${count}`)
    .join(", ");
  lines.push(
    "",
    `Session capture: ${capture.calls} calls, ${capture.ok} ok, ${capture.failed} failed${reasons ? ` (${reasons})` : ""}, ${capture.repeats} repeats skipped; ${money(capture.idleCost)} spent in hours with no session of yours`,
  );
  const { latest } = report.meter;
  lines.push(
    latest
      ? `Plan meter (Desktop app, ${new Date(latest.at).toLocaleString("en-GB")}): 5-hour ${latest.fiveHour}%, weekly ${latest.weekly}%; weekly rose ${report.meter.weeklyRise} points in this window`
      : "Plan meter: no Desktop app samples in this window",
  );
  if (report.flags.length) {
    lines.push("", "Flags:");
    for (const flag of report.flags) lines.push(`  ! ${flag}`);
  }
  lines.push("", `Not counted: ${report.notCounted}`);
  return lines.join("\n");
}

function option(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

// What Claude use cost over the last `days` days, grouped by `by` (the CLI and the local API both read this).
export async function costReport(
  days: number,
  by: GroupBy,
): Promise<SpendReport> {
  const now = Date.now();
  const records = await scanTranscripts(
    transcriptsRoot(),
    now - days * 86_400_000,
  );
  const meter = parseMeter(await readFile(meterFile(), "utf8").catch(() => ""));
  return summarizeSpend(records, {
    now,
    days,
    by,
    capture: await readExtractionLog(),
    meter,
  });
}

// `ocean cost` (T-340): what Claude use cost over the last N days, from local transcripts, the
// extraction log and the Desktop app's plan meter, with what looks wrong flagged.
export async function runCostCommand(args: string[]): Promise<void> {
  const days = Number(option(args, "--days") ?? 7);
  const by = (option(args, "--by") ?? "day") as GroupBy;
  const known = new Set(["--days", "--by", "--json", "--caps"]);
  const stray = args.filter((arg, index) =>
    arg.startsWith("-") ? !known.has(arg) : !known.has(args[index - 1]),
  );
  if (
    !Number.isInteger(days) ||
    days < 1 ||
    days > 366 ||
    !GROUPS.includes(by) ||
    stray.length
  ) {
    console.error(usage);
    process.exitCode = 1;
    return;
  }
  if (args.includes("--caps")) {
    // Evaluates the caps now (pausing a profile over its cap, like the service does) and prints.
    await checkSpendCaps(defaultNotify);
    const status = await spendCapStatus();
    console.log(
      args.includes("--json")
        ? JSON.stringify(status, null, 2)
        : [
            `Spend caps, ${status.day}`,
            ...status.items.map(
              (item) =>
                `  ${item.profile}: ${money(item.spentUsd)} of ${item.capUsd === null ? "no cap" : money(item.capUsd)} (${item.state})`,
            ),
            ...(status.items.length
              ? []
              : [
                  "  nothing to show: no spend today, or no caps set (bridge/config/spend-caps.json)",
                ]),
          ].join("\n"),
    );
    return;
  }
  const report = await costReport(days, by);
  console.log(
    args.includes("--json")
      ? JSON.stringify(report, null, 2)
      : renderSpend(report),
  );
}
