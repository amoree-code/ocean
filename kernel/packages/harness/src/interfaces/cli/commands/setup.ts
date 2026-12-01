import { runOnboardCommand } from "../onboard-command.js";
import { parseSetupArgs, SETUP_USAGE, setup } from "../setup-command.js";
import { withArgs } from "./dispatch.js";
import { commandEnv } from "./env.js";

export async function commandSetup(): Promise<void> {
  // `setup onboard` is the first-run wizard, `setup path` the shell line (were onboard, env).
  if (process.argv[3] === "onboard")
    return withArgs(process.argv.slice(4), () =>
      runOnboardCommand(process.argv.slice(3)),
    );
  if (process.argv[3] === "path") return commandEnv();
  const parsed = parseSetupArgs(process.argv.slice(3));
  if (parsed.kind === "help") console.log(SETUP_USAGE);
  else if (parsed.kind === "error") {
    console.error(`${parsed.message}\n${SETUP_USAGE}`);
    process.exitCode = 1;
  } else await setup(parsed.options);
}
