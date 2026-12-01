import { runTasksCommand } from "../tasks-command.js";
import { withArgs } from "./dispatch.js";
import { commandLoop } from "./loop.js";

export async function commandTasks(): Promise<void> {
  // `tasks loop` runs task loops (was `loop`).
  if (process.argv[3] === "loop")
    return withArgs(process.argv.slice(4), commandLoop);
  await runTasksCommand(process.argv[3] ?? "", process.argv.slice(4));
}
