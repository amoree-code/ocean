import {
  hasFailures,
  workspaceReport,
} from "@ocean/services/health/workspace-doctor.js";
import {
  captureAlarm,
  lastSweep,
} from "@ocean/work/sessions/hooks/transcript-sweep.js";
import { clientDetectFindings } from "../../../application/clients/client-detect.js";
import {
  clientFindings,
  clientLiveFindings,
} from "../../../application/clients/clients.js";
import { readClientStatus } from "../../../application/clients/connect.js";
import { desktopWatcherFindings } from "../../../application/clients/desktop-watcher.js";
import { hookTrustFindings } from "../../../application/clients/hook-trust.js";
import { nativeFindings } from "../../../application/clients/native.js";
import { silentClientFindings } from "../../../application/clients/status.js";
import { defaultWrapperManager } from "../../../composition/runtime.js";
import { browserFindings } from "../browser-findings.js";
import { runConnectorsCommand } from "../connectors-command.js";
import { gatewayFindings } from "../gateway-findings.js";
import { runProfilesCommand } from "../profiles-command.js";
import { runningServerFindings } from "../running-server-findings.js";
import { commandClient } from "./client.js";
import { type CommandHandler, withArgs } from "./dispatch.js";
import { commandMemory } from "./memory.js";
import { commandProject } from "./project.js";
import { commandRepair } from "./repair.js";
import { commandSession } from "./session.js";
import { commandSkill } from "./skill.js";
import { commandTasks } from "./tasks.js";

// Whether conversations are being saved, from the hourly reader's own record.
async function captureFindings() {
  const alarm = await captureAlarm();
  const last = await lastSweep();
  if (alarm)
    return [
      {
        code: "CAPTURE_FAILING",
        severity: "FAIL" as const,
        message: `${alarm} Run \`ocean hook transcripts\` to try now.`,
        fixable: false,
      },
    ];
  if (!last) return [];
  return [
    {
      code: "CAPTURE_OK",
      severity: "OK" as const,
      message: `Conversations saved up to ${last.at}: ${last.found} found, ${last.open} still open, ${last.unread} waiting`,
      fixable: false,
    },
  ];
}

// `doctor <area>` runs one area's check, the same as that command's own `doctor` (each area's
// word is also its command): `doctor tasks`, `doctor sessions`, ... `doctor --fix` and
// `doctor repair [--apply]` show or apply what doctor can fix (was `repair`).
const DOCTOR_AREAS: Record<string, CommandHandler> = {
  tasks: commandTasks,
  sessions: commandSession,
  profiles: () => runProfilesCommand(process.argv.slice(3)),
  connectors: () => runConnectorsCommand(process.argv.slice(3)),
  clients: commandClient,
  memory: commandMemory,
  project: commandProject,
  skills: commandSkill,
};

export async function commandDoctor(): Promise<void> {
  const [area, ...rest] = process.argv.slice(3);
  if (area === "repair") return withArgs(rest, commandRepair);
  if (process.argv.includes("--fix"))
    return withArgs(
      process.argv.slice(3).map((arg) => (arg === "--fix" ? "--apply" : arg)),
      commandRepair,
    );
  if (area && !area.startsWith("-")) {
    if (!Object.hasOwn(DOCTOR_AREAS, area)) {
      console.error(
        `Unknown doctor area: ${area}. Areas: repair, ${Object.keys(DOCTOR_AREAS).join(", ")}`,
      );
      process.exitCode = 1;
      return;
    }
    return withArgs(["doctor", ...rest], DOCTOR_AREAS[area]);
  }
  const report = await workspaceReport(defaultWrapperManager);
  // T-296: every installed AI client's `ocean` entry (supported fail, unknown warn).
  report.findings.push(
    ...(await clientFindings()),
    ...(await clientLiveFindings()),
    ...silentClientFindings(await readClientStatus()),
    ...(await desktopWatcherFindings()),
    ...(await captureFindings()),
    ...(await clientDetectFindings()),
    ...(await nativeFindings()),
    ...(await hookTrustFindings()),
    ...(await browserFindings()),
    ...(await gatewayFindings()),
    ...(await runningServerFindings()),
  );
  if (process.argv.includes("--json"))
    console.log(JSON.stringify(report, null, 2));
  else
    report.findings.forEach((finding) => {
      console.log(`${finding.severity}: ${finding.code} — ${finding.message}`);
    });
  if (hasFailures(report.findings)) process.exitCode = 1;
}
