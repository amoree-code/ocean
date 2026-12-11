import { runTasksCommand } from "../tasks-command.js";
import { withArgs } from "./dispatch.js";
import { commandDispatch } from "./dispatch-tasks.js";
import { commandDraft } from "./draft-tasks.js";
import { commandLoop } from "./loop.js";

export async function commandTasks(): Promise<void> {
  // `tasks loop` runs task loops (was `loop`).
  if (process.argv[3] === "loop")
    return withArgs(process.argv.slice(4), commandLoop);
  if (process.argv[3] === "dispatch")
    return commandDispatch(process.argv.slice(4));
  if (process.argv[3] === "draft") return commandDraft(process.argv.slice(4));
  await runTasksCommand(process.argv[3] ?? "", process.argv.slice(4));
}
