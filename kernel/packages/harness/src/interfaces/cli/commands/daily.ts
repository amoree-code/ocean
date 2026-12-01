import { runDailyCommand } from "../daily-command.js";

export async function commandDaily(): Promise<void> {
  try {
    await runDailyCommand(process.argv[3] ?? "start", process.argv.slice(4));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
