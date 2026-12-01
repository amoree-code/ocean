import { runMigrateCommand } from "../migrate-command.js";

export async function commandMigrate(): Promise<void> {
  await runMigrateCommand(process.argv.includes("--apply"));
}
