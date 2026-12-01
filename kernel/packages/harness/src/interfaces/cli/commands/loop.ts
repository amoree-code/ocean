import {
  GUARD_FLAGS,
  parseGuardFlags,
} from "@ocean/core/domain/runs/loop-guard.js";
import { oceanEnv, oceanRoot } from "@ocean/core/shared/paths.js";
import {
  listTaskLoops,
  runTaskLoopsOnce,
  runTaskLoopWorker,
  startTaskLoop,
  stopTaskLoop,
} from "@ocean/loop/loops/task-loop.js";
import { defaultAgentRuntime } from "../../../composition/runtime.js";

export async function commandLoop(): Promise<void> {
  const action = process.argv[3] ?? "status";
  if (action === "status")
    console.log(JSON.stringify(await listTaskLoops(), null, 2));
  else if (action === "start") {
    // The prompt is everything after --prompt, so the guard flags come before it.
    const promptIndex = process.argv.indexOf("--prompt");
    const head =
      promptIndex >= 0 ? process.argv.slice(0, promptIndex) : process.argv;
    const { guard, rest } = parseGuardFlags(head.slice(4));
    const [taskId, profile = "developer"] = rest.filter(
      (arg, index, all) =>
        !arg.startsWith("--") &&
        !["--interval-ms", "--max-attempts"].includes(all[index - 1] ?? ""),
    );
    const prompt =
      promptIndex >= 0 ? process.argv.slice(promptIndex + 1).join(" ") : "";
    if (!taskId || !prompt || !head.includes("--approve")) {
      console.error(
        `Usage: ocean loop start <task-id> <profile> --approve ${GUARD_FLAGS} [--interval-ms N] [--max-attempts N] --prompt <text>`,
      );
      process.exitCode = 1;
    } else {
      const value = (flag: string, fallback: number) => {
        const index = head.indexOf(flag);
        return index >= 0 ? Number(head[index + 1]) : fallback;
      };
      try {
        console.log(
          JSON.stringify(
            await startTaskLoop({
              taskId,
              profile,
              prompt,
              cwd: oceanRoot(),
              approved: true,
              guard,
              intervalMs: value("--interval-ms", 60_000),
              maxAttempts: value("--max-attempts", 2),
            }),
            null,
            2,
          ),
        );
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    }
  } else if (action === "worker-once") {
    console.log(
      JSON.stringify(
        { ran: await runTaskLoopsOnce(oceanRoot(), defaultAgentRuntime) },
        null,
        2,
      ),
    );
  } else if (action === "worker") {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    await runTaskLoopWorker(oceanRoot(), defaultAgentRuntime, {
      signal: controller.signal,
      pollMs: Number(oceanEnv("LOOP_POLL_MS") ?? 30_000),
    });
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  } else if (action === "stop") {
    const id = process.argv[4];
    if (!id) {
      console.error("Usage: ocean loop stop <loop-id>");
      process.exitCode = 1;
    } else console.log(JSON.stringify(await stopTaskLoop(id), null, 2));
  } else {
    console.error("Usage: ocean loop start|status|stop|worker-once|worker");
    process.exitCode = 1;
  }
}
