import {
  removeInstalledProvider,
  updateProvider,
} from "../../../application/install/provider-installer.js";
import {
  defaultProviderRegistry,
  defaultWrapperManager,
} from "../../../composition/runtime.js";

export async function commandUpdateOrRemove(
  command: "update" | "remove",
): Promise<void> {
  const id = process.argv[3];
  if (!id || !process.argv.includes("--yes")) {
    console.error(`Usage: ocean ${command} <client> --yes`);
    process.exitCode = 2;
  } else {
    try {
      const result =
        command === "update"
          ? await updateProvider(
              id,
              true,
              defaultWrapperManager,
              defaultProviderRegistry,
            )
          : await removeInstalledProvider(id, true, defaultWrapperManager);
      console.log(
        JSON.stringify(
          {
            [command === "update" ? "updated" : "removed"]: true,
            provider: result,
          },
          null,
          2,
        ),
      );
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  }
}
