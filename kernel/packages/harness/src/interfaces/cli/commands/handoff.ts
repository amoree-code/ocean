import { runHandoffCommand } from "../handoff-command.js";

export async function commandHandoff(): Promise<void> {
  try {
    await runHandoffCommand(process.argv[3] ?? "list", process.argv.slice(4));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
