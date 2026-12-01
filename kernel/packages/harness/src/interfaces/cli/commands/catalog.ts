import {
  installPlan,
  listInstallSpecs,
} from "../../../application/install/provider-installer.js";

export async function commandCatalog(): Promise<void> {
  console.log(
    JSON.stringify(
      listInstallSpecs().map((spec) => ({
        id: spec.provider.id,
        command: spec.provider.command,
        installer: installPlan(spec.provider.id),
      })),
      null,
      2,
    ),
  );
}
