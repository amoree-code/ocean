import {
  runContextCommand,
  runContextCostCommand,
} from "../context-command.js";

export async function commandContext(): Promise<void> {
  if (process.argv[3] === "cost") {
    await runContextCostCommand(process.argv.slice(4));
    return;
  }
  await runContextCommand(process.argv.includes("--json"));
}
