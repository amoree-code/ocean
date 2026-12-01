import { runCostCommand } from "../cost-command.js";
import { runSessionsCommand } from "../sessions-command.js";

// `cost` is Claude use at list price; `cost --source extraction` is what session capture's
// extraction calls cost (was `sessions cost`, which still works).
export async function commandCost(): Promise<void> {
  const args = process.argv.slice(3);
  const at = args.indexOf("--source");
  if (at >= 0 && args[at + 1] === "extraction")
    return runSessionsCommand([
      "cost",
      ...args.filter((_, index) => index !== at && index !== at + 1),
    ]);
  return runCostCommand(args);
}
