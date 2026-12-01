import { runMarketCommand } from "../market-command.js";

export async function commandMarket(): Promise<void> {
  try {
    await runMarketCommand(process.argv[3] ?? "", process.argv.slice(4));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
