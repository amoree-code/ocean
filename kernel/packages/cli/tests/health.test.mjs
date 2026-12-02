import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  failureIdFor,
  openRecurringFailures,
} from "@ocean/services/health/auto-open.js";
import { listFailures } from "@ocean/services/health/failures.js";
import {
  buildHealthReport,
  overdueAfterMs,
  renderHealth,
  scheduleFindings,
} from "@ocean/services/health/report.js";
import { serviceStatus } from "../dist/infrastructure/process/service.js";

// T-344 (3b): one health model, failures opened by the service, `service status` that never
// starts a runtime.

const HOUR = 3_600_000;
const NOW = new Date("2026-12-01T12:00:00Z");
const iso = (hoursAgo) =>
  new Date(NOW.getTime() - hoursAgo * HOUR).toISOString();
const empty = {
  doctor: [],
  telemetry: [],
  failures: [],
  schedules: [],
  scorecard: [],
};

const previousRoot = process.env.OCEAN_ROOT;
const dirs = [];
test.after(async () => {
  if (previousRoot === undefined) delete process.env.OCEAN_ROOT;
  else process.env.OCEAN_ROOT = previousRoot;
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});
async function tmp(prefix) {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

test("nothing to look at is ok; severities come from the source and sort worst first", () => {
  assert.equal(buildHealthReport(empty, NOW).status, "ok");
  const report = buildHealthReport(
    {
      ...empty,
      doctor: [
        { code: "A", severity: "OK", message: "fine", fixable: false },
        { code: "B", severity: "WARN", message: "meh", fixable: true },
        {
          code: "C",
          severity: "FAIL",
          path: "x",
          message: "bad",
          fixable: false,
        },
      ],
      failures: [
        {
          id: "f1",
          signature: "s1",
          status: "open",
          recent: 0,
          sinceAbsorbed: 0,
        },
        {
          id: "f2",
          signature: "s2",
          status: "absorbed",
          recent: 0,
          sinceAbsorbed: 2,
        },
      ],
    },
    NOW,
  );
  assert.equal(report.status, "fail");
  assert.deepEqual(report.counts, { fail: 2, warn: 1, info: 1 });
  assert.deepEqual(
    report.findings.map((f) => f.severity),
    ["fail", "fail", "warn", "info"],
  );
  const warn = report.findings.find((f) => f.id === "doctor:B");
  assert.equal(warn.action, "ocean doctor --fix");
  assert.equal(
    report.findings.find((f) => f.id === "doctor:C:x").action,
    undefined,
  );
  assert.match(
    renderHealth(report),
    /^Ocean health: fail \(2 fail, 1 warn, 1 info\)/,
  );
});

test("a failed scheduled run shows as a finding", () => {
  const report = buildHealthReport(
    { ...empty, scheduleRunError: "Profile requires an approved run contract" },
    NOW,
  );
  assert.equal(report.findings[0].id, "schedule-run-error");
  assert.match(report.findings[0].message, /approved run contract/);
});

test("telemetry only counts when no failure record tracks its signature", () => {
  const telemetry = [
    { line: "a [x]: boom", signature: "run/Boom/aaaaaaaa", sessions: 3 },
    { line: "b [y]: pow", signature: "run/Pow/bbbbbbbb", sessions: 4 },
  ];
  const report = buildHealthReport(
    {
      ...empty,
      telemetry,
      failures: [
        {
          id: "t",
          signature: "run/Boom/aaaaaaaa",
          status: "open",
          recent: 1,
          sinceAbsorbed: 0,
        },
      ],
    },
    NOW,
  );
  const ids = report.findings.map((f) => f.id);
  assert.ok(ids.includes("telemetry:run/Pow/bbbbbbbb"));
  assert.ok(!ids.includes("telemetry:run/Boom/aaaaaaaa"));
});

test("a schedule is late only after missing its interval twice, and never by under two hours", () => {
  assert.equal(overdueAfterMs(HOUR), 2 * HOUR);
  assert.equal(overdueAfterMs(24 * HOUR), 48 * HOUR);
  const base = { id: "s", enabled: true, intervalMs: 24 * HOUR };
  const at = (h, extra = {}) =>
    scheduleFindings([{ ...base, nextRunAt: iso(h), ...extra }], NOW.getTime());
  assert.equal(at(47).length, 0);
  assert.equal(at(49)[0].id, "schedule-overdue:s");
  assert.match(at(66)[0].message, /66 h late/);
  assert.equal(at(100, { enabled: false }).length, 0);
  // retryAt, when set, is the real due time.
  assert.equal(at(100, { retryAt: iso(1) }).length, 0);
  assert.equal(at(0, { stoppedReason: "budget" })[0].id, "schedule-stopped:s");
});

test("an untracked recurring signature opens one record; a tracked or repeat one opens none", async () => {
  const root = await tmp("ocean-health-");
  process.env.OCEAN_ROOT = root;
  const sig = "run/TypeError/1a2b3c4d";
  assert.equal(failureIdFor(sig), "auto-run-typeerror-1a2b3c4d");
  const findings = [
    {
      line: "[claude]: TypeError: x is not a function",
      signature: sig,
      sessions: 5,
    },
    { line: "no signature", sessions: 9 },
    { line: "tracked", signature: "run/Old/ffffffff", sessions: 3 },
  ];
  const tracked = new Set(["run/Old/ffffffff"]);
  const opened = await openRecurringFailures(findings, tracked, NOW);
  assert.deepEqual(
    opened.map((r) => r.id),
    ["auto-run-typeerror-1a2b3c4d"],
  );
  assert.match(opened[0].mechanism, /Not triaged yet.*5 sessions/);
  // The set now includes it, so a second pass is a no-op.
  assert.equal((await openRecurringFailures(findings, tracked, NOW)).length, 0);
  assert.equal(
    (await listFailures()).filter((r) => r.signature === sig).length,
    1,
  );
});

test("serviceStatus asks the manager and never starts anything", async () => {
  const home = await tmp("ocean-svc-");
  const calls = [];
  const run = (answer) => async (command, args) => {
    calls.push([command, ...args]);
    if (answer instanceof Error) throw answer;
    return { stdout: answer };
  };
  assert.deepEqual(
    await serviceStatus({ home, platform: "darwin", run: run("") }),
    { platform: "darwin", installed: false, running: false, pid: null },
  );
  assert.equal(calls.length, 0);

  const plist = path.join(home, "Library", "LaunchAgents");
  await mkdir(plist, { recursive: true });
  await writeFile(path.join(plist, "com.ocean.runtime.plist"), "x");
  const up = await serviceStatus({
    home,
    platform: "darwin",
    run: run("state = running\n\tpid = 4242\n"),
  });
  assert.deepEqual([up.running, up.pid], [true, 4242]);
  const down = await serviceStatus({
    home,
    platform: "darwin",
    run: run(new Error("no")),
  });
  assert.deepEqual(
    [down.installed, down.running, down.pid],
    [true, false, null],
  );
  assert.ok(
    calls.every(([command, sub]) => command === "launchctl" && sub === "print"),
  );

  const unit = path.join(home, ".config", "systemd", "user");
  await mkdir(unit, { recursive: true });
  await writeFile(path.join(unit, "ocean.service"), "x");
  const linux = await serviceStatus({
    home,
    platform: "linux",
    run: run("ActiveState=active\nMainPID=77\n"),
  });
  assert.deepEqual([linux.running, linux.pid], [true, 77]);
  assert.equal(
    (await serviceStatus({ home, platform: "win32", run: run("") })).running,
    null,
  );
});

test("`ocean service bogus` is rejected instead of starting a second runtime", async () => {
  const main = fileURLToPath(new URL("../dist/main.js", import.meta.url));
  await assert.rejects(
    promisify(execFile)(process.execPath, [main, "service", "bogus"], {
      timeout: 20_000,
    }),
    (error) =>
      error.code === 1 && /Unknown service command: bogus/.test(error.stderr),
  );
});
