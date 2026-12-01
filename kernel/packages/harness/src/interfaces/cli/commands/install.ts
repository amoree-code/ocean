import {
  findInstallSpec,
  installPlan,
  installProvider,
} from "../../../application/install/provider-installer.js";
import {
  defaultProviderRegistry,
  defaultWrapperManager,
} from "../../../composition/runtime.js";

export async function commandInstall(): Promise<void> {
  const id = process.argv[3];
  if (!id) {
    console.error("Usage: ocean install <client> [--yes]");
    process.exitCode = 1;
  } else {
    try {
      const spec = findInstallSpec(id);
      if (!process.argv.includes("--yes")) {
        console.log(
          JSON.stringify(
            { approvalRequired: true, plan: installPlan(spec.provider.id) },
            null,
            2,
          ),
        );
        process.exitCode = 2;
      } else {
        const result = await installProvider(
          spec.provider.id,
          true,
          defaultWrapperManager,
          defaultProviderRegistry,
        );
        console.log(
          JSON.stringify(
            {
              installed: true,
              provider: result.provider,
              executable: result.executable,
            },
            null,
            2,
          ),
        );
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  }
}
