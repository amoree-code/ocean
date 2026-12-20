import { adoptRepo } from "@ocean/connect/adopt/adopt-service.js";
import {
  runRemoveCommand,
  runUpdateCommand,
} from "./adopt-lifecycle-command.js";
import { runRegisterCommand } from "./adopt-register-command.js";

export const adoptUsage =
  "Usage: ocean adopt <github-url> [--dry-run] [--json] | register <owner__repo|github-url> --profile <name>[,<name>...] [--skill <folder>] [--kind skill|mcp] [--json] | update <owner__repo> [--json] | remove <owner__repo> [--skill <folder> | --all] [--delete-copy] [--json]";

// `ocean adopt <url>`: shallow-clone a public GitHub repository without running anything in it,
// work out which Ocean slot it fits and write a knowledge note. It registers nothing; `adopt register` does that.
export async function runAdoptCommand(args: string[]): Promise<void> {
  if (args[0] === "register") return runRegisterCommand(args.slice(1));
  if (args[0] === "update") return runUpdateCommand(args.slice(1));
  if (args[0] === "remove") return runRemoveCommand(args.slice(1));
  const flags = new Set(args.filter((arg) => arg.startsWith("--")));
  const unknown = [...flags].filter(
    (flag) => !["--dry-run", "--json"].includes(flag),
  );
  const urls = args.filter((arg) => !arg.startsWith("--"));
  if (unknown.length || urls.length !== 1) throw new Error(adoptUsage);
  const result = await adoptRepo({
    url: urls[0],
    dryRun: flags.has("--dry-run"),
  });
  if (flags.has("--json")) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const lines = [
    `${result.repo} @ ${result.sha.slice(0, 7)}`,
    `slot: ${result.slot} (${result.confidence} confidence)`,
    ...result.evidence.map((line) => `  - ${line}`),
    ...(result.also.length
      ? [`also looks like: ${result.also.join(", ")}`]
      : []),
    `license: ${result.license}`,
    ...(result.risks.length
      ? ["risks:", ...result.risks.map((risk) => `  - ${risk}`)]
      : []),
    `note: ${result.notePath}`,
    `copy: ${result.clonePath}`,
    result.dryRun
      ? "Dry run: nothing was written. Nothing in the repository was installed or run."
      : "Nothing in the repository was installed or run. To use it: ocean adopt register <owner__repo> --profile <name>.",
  ];
  console.log(lines.join("\n"));
}
