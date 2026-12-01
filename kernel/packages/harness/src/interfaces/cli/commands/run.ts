import { resolveProfileName } from "@ocean/core/domain/profiles/runtime-config.js";
import { oceanRoot } from "@ocean/core/shared/paths.js";
import { runAgent } from "@ocean/work/runs/run-agent.js";
import { selectProfileForTask } from "../../../application/profiles/profile-suggestion.js";
import { defaultAgentRuntime } from "../../../composition/runtime.js";
import { loadRuntimeConfig } from "../../../infrastructure/filesystem/runtime-config-loader.js";
import { withArgs } from "./dispatch.js";
import { commandIntent } from "./intent.js";
import { commandOperate } from "./operate.js";

export async function commandRun(): Promise<void> {
  // `run --op <text>` runs the operation a plain-language request names; with `--dry` it only
  // classifies it (were `operate` and `intent classify`).
  if (process.argv[3] === "--op") {
    const rest = process.argv.slice(4);
    if (rest[0] === "--dry")
      return withArgs(["classify", ...rest.slice(1)], commandIntent);
    return withArgs(rest, commandOperate);
  }
  const profileIndex = process.argv.indexOf("--profile");
  const promptIndex = process.argv.indexOf("--prompt");
  const clientIndex = process.argv.indexOf("--client");
  const taskIndex = process.argv.indexOf("--task");
  const handoffIndex = process.argv.indexOf("--handoff");
  // --profile, then runtime.json's defaultProfile, then the historical "default" while no
  // runtime.json exists. A named profile that does not exist fails; nothing falls back.
  const explicitProfile =
    profileIndex >= 0 ? process.argv[profileIndex + 1] : undefined;
  if (
    profileIndex >= 0 &&
    (!explicitProfile || explicitProfile.startsWith("--"))
  ) {
    console.error("Usage: ocean run --profile <name> ... --prompt <text>");
    process.exitCode = 1;
    return;
  }
  // runtime.json is read only when it is needed, so a broken one cannot block an explicit run.
  const runtimeConfig = explicitProfile ? null : await loadRuntimeConfig();
  const client = clientIndex >= 0 ? process.argv[clientIndex + 1] : undefined;
  const taskId = taskIndex >= 0 ? process.argv[taskIndex + 1] : undefined;
  // T-296: with `autoProfile` on, a run for a task without --profile takes the suggested one.
  const profileName =
    runtimeConfig?.autoProfile && taskId
      ? (await selectProfileForTask(taskId, { cwd: process.cwd() })).profile
      : resolveProfileName(explicitProfile, runtimeConfig);
  const handoffId =
    handoffIndex >= 0 ? process.argv[handoffIndex + 1] : undefined;
  const prompt =
    promptIndex >= 0 ? process.argv.slice(promptIndex + 1).join(" ") : "";
  if (!profileName || !prompt) {
    console.error(
      "Usage: ocean run --profile <name> [--client <client>] [--task <id>] [--handoff <id>] --prompt <text>",
    );
    process.exitCode = 1;
  } else {
    const session = await runAgent(
      { profileName, client, taskId, handoffId, prompt, cwd: oceanRoot() },
      defaultAgentRuntime,
    );
    console.log(
      JSON.stringify({ sessionId: session.sessionId, status: session.status }),
    );
  }
}
