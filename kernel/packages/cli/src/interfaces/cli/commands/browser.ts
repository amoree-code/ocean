import { runBrowserCommand } from "../browser-command.js";

export async function commandBrowser(): Promise<void> {
  await runBrowserCommand(process.argv[3] ?? "", process.argv.slice(4));
}
