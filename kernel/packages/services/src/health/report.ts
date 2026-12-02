import type { FailureRecurrence } from "./failures.js";
import type { ScorecardRow } from "./scorecard.js";
import type { TelemetryFinding } from "./telemetry.js";
import type { Finding as DoctorFinding } from "./workspace-doctor.js";

// One health model (T-344, 3b): the doctor's findings, session telemetry, failure records,
// schedules and the scorecard numbers read into one report, so `ocean health`, the service and
// (3d) the local API all say the same thing. Pure: callers collect the input, this decides what
// needs the owner's eye.

type HealthSeverity = "fail" | "warn" | "info";
type HealthSource =
  | "doctor"
  | "failures"
  | "telemetry"
  | "schedules"
  | "service";

type HealthFinding = {
  // Stable across runs, so a notifier can tell a new finding from one it already raised.
  id: string;
  severity: HealthSeverity;
  source: HealthSource;
  message: string;
  // The command that deals with it, when there is one.
  action?: string;
};

type ScheduleHealth = {
  id: string;
  enabled: boolean;
  intervalMs: number;
  nextRunAt: string;
  retryAt?: string;
  stoppedReason?: string;
};

export type HealthInput = {
  doctor: DoctorFinding[];
  telemetry: TelemetryFinding[];
  failures: FailureRecurrence[];
  schedules: ScheduleHealth[];
  // The last `schedule run-due` outcome when it failed (bridge/state/schedule-runs.log).
  scheduleRunError?: string;
  scorecard: ScorecardRow[];
};

export type HealthReport = {
  generatedAt: string;
  // The worst severity present; `ok` when there is nothing to look at.
  status: "ok" | "warn" | "fail";
  counts: Record<HealthSeverity, number>;
  findings: HealthFinding[];
  scorecard: ScorecardRow[];
};

const HOUR_MS = 3_600_000;

// A schedule runs when due and the service looks hourly, so it is only late once it has missed
// its own interval twice over (and never by less than two service ticks).
export const overdueAfterMs = (intervalMs: number) =>
  Math.max(intervalMs * 2, 2 * HOUR_MS);

function doctorFindings(findings: DoctorFinding[]): HealthFinding[] {
  return findings
    .filter((finding) => finding.severity !== "OK")
    .map((finding) => ({
      id: `doctor:${finding.code}${finding.path ? `:${finding.path}` : ""}`,
      severity: finding.severity === "FAIL" ? "fail" : "warn",
      source: "doctor",
      message: finding.message,
      action: finding.fixable ? "ocean doctor --fix" : undefined,
    }));
}

function failureFindings(failures: FailureRecurrence[]): HealthFinding[] {
  const out: HealthFinding[] = [];
  for (const entry of failures) {
    if (entry.status === "absorbed" && entry.sinceAbsorbed > 0)
      out.push({
        id: `failure-back:${entry.id}`,
        severity: "fail",
        source: "failures",
        message: `${entry.id} came back in ${entry.sinceAbsorbed} sessions after it was absorbed`,
        action: `ocean failures climb ${entry.id}`,
      });
    else if (entry.status === "open" || entry.status === "fix-landing")
      out.push({
        id: `failure-open:${entry.id}`,
        severity: entry.recent > 0 ? "warn" : "info",
        source: "failures",
        message: `${entry.id} is ${entry.status}: ${entry.recent} sessions in the last 14 days`,
        action: `ocean failures status ${entry.id}`,
      });
  }
  return out;
}

function telemetryFindings(
  findings: TelemetryFinding[],
  tracked: Set<string>,
): HealthFinding[] {
  return findings
    .filter((finding) => !finding.signature || !tracked.has(finding.signature))
    .map((finding) => ({
      id: `telemetry:${finding.signature ?? finding.line}`,
      severity: "warn",
      source: "telemetry",
      message: finding.line,
    }));
}

export function scheduleFindings(
  schedules: ScheduleHealth[],
  now: number,
): HealthFinding[] {
  const out: HealthFinding[] = [];
  for (const schedule of schedules) {
    if (schedule.stoppedReason)
      out.push({
        id: `schedule-stopped:${schedule.id}`,
        severity: "warn",
        source: "schedules",
        message: `${schedule.id} was stopped: ${schedule.stoppedReason}`,
        action: `ocean schedule enable ${schedule.id}`,
      });
    if (!schedule.enabled) continue;
    const due = Date.parse(schedule.retryAt ?? schedule.nextRunAt);
    const late = now - due;
    if (Number.isFinite(late) && late > overdueAfterMs(schedule.intervalMs))
      out.push({
        id: `schedule-overdue:${schedule.id}`,
        severity: "warn",
        source: "schedules",
        message: `${schedule.id} was due ${new Date(due).toISOString()} and has not run (${Math.floor(late / HOUR_MS)} h late)`,
        action: "ocean schedule run-due",
      });
  }
  return out;
}

const ORDER: Record<HealthSeverity, number> = { fail: 0, warn: 1, info: 2 };

export function buildHealthReport(
  input: HealthInput,
  now: Date = new Date(),
): HealthReport {
  const tracked = new Set(input.failures.map((entry) => entry.signature));
  const findings = [
    ...doctorFindings(input.doctor),
    ...failureFindings(input.failures),
    ...telemetryFindings(input.telemetry, tracked),
    ...scheduleFindings(input.schedules, now.getTime()),
    ...(input.scheduleRunError
      ? [
          {
            id: "schedule-run-error",
            severity: "warn" as const,
            source: "schedules" as const,
            message: `the last scheduled run failed: ${input.scheduleRunError}`,
            action: "ocean schedule run-due",
          },
        ]
      : []),
  ].sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  const counts = { fail: 0, warn: 0, info: 0 };
  for (const finding of findings) counts[finding.severity] += 1;
  return {
    generatedAt: now.toISOString(),
    status: counts.fail ? "fail" : counts.warn ? "warn" : "ok",
    counts,
    findings,
    scorecard: input.scorecard,
  };
}

export function renderHealth(report: HealthReport): string {
  const lines = [
    `Ocean health: ${report.status} (${report.counts.fail} fail, ${report.counts.warn} warn, ${report.counts.info} info)`,
  ];
  for (const finding of report.findings)
    lines.push(
      `  ${finding.severity.toUpperCase().padEnd(4)}  [${finding.source}] ${finding.message}${finding.action ? `  → ${finding.action}` : ""}`,
    );
  return lines.join("\n");
}
