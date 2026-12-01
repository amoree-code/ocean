import { runObserveCommand } from "../observe-command.js";

export async function commandObserve(): Promise<void> {
  try {
    await runObserveCommand(process.argv.slice(3));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
