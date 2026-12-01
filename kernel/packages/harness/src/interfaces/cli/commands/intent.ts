import { classifyIntent } from "@ocean/context/context/intent-router.js";
import { knownTaskPrefixes } from "@ocean/core/shared/project-resolution.js";

export async function commandIntent(): Promise<void> {
  const action = process.argv[3] ?? "classify";
  if (action !== "classify") {
    console.error("Usage: ocean intent classify <text>");
    process.exitCode = 1;
  } else {
    const text = process.argv.slice(4).join(" ");
    console.log(
      JSON.stringify(classifyIntent(text, await knownTaskPrefixes())),
    );
  }
}
