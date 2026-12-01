import { runLifecycleCommand } from "../governance-command.js";

export async function commandLifecycle(): Promise<void> {
  await runLifecycleCommand(process.argv.slice(3));
}
