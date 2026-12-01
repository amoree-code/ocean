import { runLayoutCommand } from "../layout-command.js";

export async function commandLayout(): Promise<void> {
  try {
    await runLayoutCommand(process.argv.slice(3));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
