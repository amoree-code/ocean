import { runIdeaCommand } from "../idea-command.js";

export async function commandIdea(): Promise<void> {
  try {
    await runIdeaCommand(process.argv[3] ?? "list", process.argv.slice(4));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
