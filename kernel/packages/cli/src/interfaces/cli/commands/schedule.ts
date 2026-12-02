import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import {
  GUARD_FLAGS,
  type LoopGuard,
  parseGuardFlags,
} from "@ocean/core/domain/runs/loop-guard.js";
import {
  oceanEnv,
  oceanPath,
  oceanRoot,
  SYSTEM_DIR,
} from "@ocean/core/shared/paths.js";
import {
  listSchedules,
  runDueSchedules,
  runSchedule,
  runSchedulerWorker,
  runSchedulerWorkerOnce,
  saveSchedule,
  setScheduleEnabled,
} from "../../../application/scheduler/local-scheduler.js";
import { defaultAgentRuntime } from "../../../composition/runtime.js";

export async function commandSchedule(): Promise<void> {
  const action = process.argv[3] ?? "list";
  if (action === "list")
    console.log(JSON.stringify(await listSchedules(), null, 2));
  else if (action === "add") {
    const { guard, rest } = parseGuardFlags(process.argv.slice(4));
    const [id, profile, intervalMs, ...prompt] = rest;
    if (!id || !profile || !intervalMs || !prompt.length) {
      console.error(
        `Usage: ocean schedule add <id> <profile> <interval-ms> ${GUARD_FLAGS} <prompt>`,
      );
      process.exitCode = 1;
    } else
      try {
        await saveSchedule({
          id,
          profile,
          prompt: prompt.join(" "),
          intervalMs: Number(intervalMs),
          nextRunAt: new Date().toISOString(),
          enabled: true,
          guard: guard as LoopGuard,
        });
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
  } else if (action === "run-due") {
    // The service runs this with its output discarded, so every outcome (ran, or why it threw) is
    // also appended to bridge/state/schedule-runs.log, where a schedule that never runs can be
    // diagnosed (T-344: scholarship-watch was 66 h late with nothing to read).
    let outcome: { ran: string[] } | { error: string };
    try {
      outcome = {
        ran: await runDueSchedules(oceanRoot(), defaultAgentRuntime),
      };
    } catch (error) {
      outcome = {
        error: error instanceof Error ? error.message : String(error),
      };
      process.exitCode = 1;
    }
    console.log(JSON.stringify(outcome, null, 2));
    const log = oceanPath(SYSTEM_DIR, "state", "schedule-runs.log");
    await mkdir(path.dirname(log), { recursive: true });
    await appendFile(
      log,
      `${JSON.stringify({ at: new Date().toISOString(), ...outcome })}\n`,
    ).catch(() => undefined);
  } else if (action === "worker-once")
    console.log(
      JSON.stringify(
        { ran: await runSchedulerWorkerOnce(oceanRoot(), defaultAgentRuntime) },
        null,
        2,
      ),
    );
  else if (action === "worker") {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    await runSchedulerWorker(oceanRoot(), defaultAgentRuntime, {
      signal: controller.signal,
      pollMs: Number(oceanEnv("SCHEDULER_POLL_MS") ?? 30_000),
    });
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  } else if (action === "enable" || action === "disable")
    console.log(
      JSON.stringify(
        await setScheduleEnabled(process.argv[4] ?? "", action === "enable"),
        null,
        2,
      ),
    );
  else if (action === "run-now")
    await runSchedule(process.argv[4] ?? "", oceanRoot(), defaultAgentRuntime);
  else {
    console.error(
      "Usage: ocean schedule list|add|enable|disable|run-due|run-now|worker-once|worker",
    );
    process.exitCode = 1;
  }
}
