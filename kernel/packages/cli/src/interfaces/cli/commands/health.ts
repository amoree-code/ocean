import { localDate } from "@ocean/core/shared/local-date.js";
import { renderHealth } from "@ocean/services/health/report.js";
import { runCuratorCommand } from "../curator-command.js";
import { runFailuresCommand } from "../failures-command.js";
import {
  collectHealthReport,
  runHealthCheck,
} from "../health/health-report.js";
import { runScorecardCommand } from "../scorecard-command.js";
import { runTelemetryCommand } from "../telemetry-command.js";
import { runUpkeepCommand } from "../upkeep-command.js";
import { router } from "./dispatch.js";

const rest = () => process.argv.slice(3);
const USAGE = "Usage: ocean health [--json] | check [--if-due]";

// `ocean health [--json]`: one report from the doctor, telemetry, failure records, schedules and
// the scorecard (T-344). `health check [--if-due]` is what the service runs daily: it also opens a
// failure record for any new recurring error and saves the report. The older views stay as
// subcommands: `health failures`, `telemetry`, `curator`, `nightly` (was `upkeep`), `scorecard`.
async function health(args: string[]): Promise<void> {
  const unknown = args.filter((arg) => arg !== "--json");
  if (unknown.length) throw new Error(USAGE);
  const report = await collectHealthReport();
  console.log(
    args.includes("--json")
      ? JSON.stringify(report, null, 2)
      : renderHealth(report),
  );
}

async function check(args: string[]): Promise<void> {
  const unknown = args.filter((arg) => arg !== "--if-due");
  if (unknown.length) throw new Error(USAGE);
  const saved = await runHealthCheck({
    today: localDate(),
    ifDue: args.includes("--if-due"),
  });
  console.log(
    JSON.stringify(
      saved
        ? { status: saved.report.status, opened: saved.opened }
        : { health: "checked today" },
      null,
      2,
    ),
  );
}

export const commandHealth = router(
  {
    failures: { drop: () => runFailuresCommand(rest()) },
    telemetry: { drop: () => runTelemetryCommand(rest()) },
    curator: { drop: () => runCuratorCommand(rest()) },
    nightly: { drop: () => runUpkeepCommand(rest()) },
    scorecard: { drop: () => runScorecardCommand(rest()) },
    check: { drop: () => check(rest()) },
  },
  () => health(rest()),
);
