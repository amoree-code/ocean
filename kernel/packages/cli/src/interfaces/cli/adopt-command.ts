import { adoptRepo } from "@ocean/connect/adopt/adopt-service.js";

export const adoptUsage =
  "Usage: ocean adopt <github-url> [--dry-run] [--json]";

// `ocean adopt <url>`: shallow-clone a public GitHub repository without running anything in it,
// work out which Ocean slot it fits and write a knowledge note. It registers nothing yet.
export async function runAdoptCommand(args: string[]): Promise<void> {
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
      : "Nothing in the repository was installed or run. Registering it into a profile is not built yet.",
  ];
  console.log(lines.join("\n"));
}
