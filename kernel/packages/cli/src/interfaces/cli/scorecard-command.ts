import { localDate } from "@ocean/core/shared/local-date.js";
import {
  renderTable,
  scorecardRows,
  writeScorecard,
} from "@ocean/services/health/scorecard.js";
import { collectHealthData } from "./health/collect.js";

const USAGE = "Usage: ocean scorecard [--json] [--write]";

// `ocean scorecard [--json] [--write]` (T-318): Ocean's health numbers from real data; --write
// also saves 01-daily/reports/scorecard/YYYY-MM-DD.md.
export async function runScorecardCommand(args: string[]): Promise<void> {
  const unknown = args.filter((arg) => !["--json", "--write"].includes(arg));
  if (unknown.length) throw new Error(USAGE);
  const rows = scorecardRows((await collectHealthData()).scorecard);
  console.log(
    args.includes("--json")
      ? JSON.stringify({ date: localDate(), rows }, null, 2)
      : renderTable(rows),
  );
  if (args.includes("--write"))
    console.error(`Saved ${await writeScorecard(rows, localDate())}`);
}
