import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { atomicWrite } from "@ocean/core/shared/fs-utils.js";
import { oceanPath, SYSTEM_DIR } from "@ocean/core/shared/paths.js";
import { openRecurringFailures } from "@ocean/services/health/auto-open.js";
import { listFailures } from "@ocean/services/health/failures.js";
import {
  buildHealthReport,
  type HealthReport,
} from "@ocean/services/health/report.js";
import { scorecardRows } from "@ocean/services/health/scorecard.js";
import { workspaceReport } from "@ocean/services/health/workspace-doctor.js";
import { listSchedules } from "../../../application/scheduler/local-scheduler.js";
import { defaultNotify } from "../../../composition/notify.js";
import { defaultWrapperManager } from "../../../composition/runtime.js";
import { collectHealthData } from "./collect.js";

// The one health model's collector (T-344, 3b): reads every source once and builds the report.
// `check` is what the service runs daily: it also opens a failure record for each recurring
// error that has none, and saves the report where the local API and the notifier read it.

const stateFile = () => oceanPath(SYSTEM_DIR, "state", "health.json");

// `schedule run-due` appends one JSON line per run; only the newest line says whether it works now.
async function lastScheduleRunError(): Promise<string | undefined> {
  try {
    const lines = (
      await readFile(
        oceanPath(SYSTEM_DIR, "state", "schedule-runs.log"),
        "utf8",
      )
    )
      .trim()
      .split("\n");
    const last = JSON.parse(lines[lines.length - 1] ?? "{}") as {
      error?: string;
    };
    return last.error;
  } catch {
    return undefined;
  }
}

export async function collectHealthReport(
  data?: Awaited<ReturnType<typeof collectHealthData>>,
): Promise<HealthReport> {
  const { scorecard, telemetry } = data ?? (await collectHealthData());
  return buildHealthReport({
    doctor: (await workspaceReport(defaultWrapperManager)).findings,
    telemetry,
    failures: scorecard.failures,
    schedules: await listSchedules(),
    scheduleRunError: await lastScheduleRunError(),
    scorecard: scorecardRows(scorecard),
  });
}

type SavedHealth = { day: string; report: HealthReport; opened: string[] };

export async function readSavedHealth(): Promise<SavedHealth | null> {
  try {
    return JSON.parse(await readFile(stateFile(), "utf8")) as SavedHealth;
  } catch {
    return null;
  }
}

export async function runHealthCheck(options: {
  today: string;
  ifDue: boolean;
}): Promise<SavedHealth | null> {
  if (options.ifDue && (await readSavedHealth())?.day === options.today)
    return null;
  const data = await collectHealthData();
  const tracked = new Set(
    (await listFailures()).map((record) => record.signature),
  );
  const records = await openRecurringFailures(data.telemetry, tracked);
  const opened = records.map((record) => record.id);
  // The report lists the error as recurring this once; the record it now has shows from the next.
  const report = await collectHealthReport(data);
  const saved = { day: options.today, report, opened };
  await mkdir(path.dirname(stateFile()), { recursive: true });
  await atomicWrite(stateFile(), `${JSON.stringify(saved, null, 2)}\n`);
  // One notification per new failure; quiet hours and muting are the notify port's business.
  for (const record of records)
    await defaultNotify({
      kind: "new-failure",
      title: "Ocean",
      subtitle: "New recurring failure",
      body: `${record.title}. Triage: ocean failures status ${record.id}`,
    });
  return saved;
}
