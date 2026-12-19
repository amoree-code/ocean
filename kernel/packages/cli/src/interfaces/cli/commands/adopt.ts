import { runAdoptCommand } from "../adopt-command.js";

export async function commandAdopt(): Promise<void> {
  try {
    await runAdoptCommand(process.argv.slice(3));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
