import { runMemoryCommand } from "../memory-command.js";

export async function commandMemory(): Promise<void> {
  await runMemoryCommand(process.argv[3] ?? "", process.argv.slice(4));
}
