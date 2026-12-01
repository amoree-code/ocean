import { runPolicyCommand } from "../governance-command.js";
import { withArgs } from "./dispatch.js";
import { commandLifecycle } from "./lifecycle.js";

export async function commandPolicy(): Promise<void> {
  // `policy checkpoint` decides whether work should checkpoint now (was `lifecycle`).
  if (process.argv[3] === "checkpoint")
    return withArgs(process.argv.slice(4), commandLifecycle);
  try {
    await runPolicyCommand(process.argv[3] ?? "list");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
