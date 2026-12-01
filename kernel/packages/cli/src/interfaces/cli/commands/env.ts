import { installShellPath } from "../../../infrastructure/wrappers/wrapper-manager.js";

export async function commandEnv(): Promise<void> {
  console.log(await installShellPath());
}
