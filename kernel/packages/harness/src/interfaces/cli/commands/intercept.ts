import { intercept } from "../intercept-command.js";

export async function commandIntercept(): Promise<void> {
  const clientIndex = process.argv.indexOf("--client");
  const executableIndex = process.argv.indexOf("--executable");
  const separatorIndex = process.argv.indexOf("--");
  const client = clientIndex >= 0 ? process.argv[clientIndex + 1] : "";
  const args =
    separatorIndex >= 0 ? process.argv.slice(separatorIndex + 1) : [];
  if (!client) {
    console.error("Usage: ocean intercept --client <provider> -- [args]");
    process.exitCode = 1;
  } else {
    process.exitCode = await intercept(
      client,
      args,
      executableIndex >= 0
        ? {
            originalExecutable: process.argv[executableIndex + 1],
            entryPoint: "desktop-wrapper",
            controlLevel: "managed-partial",
          }
        : undefined,
    );
  }
}
