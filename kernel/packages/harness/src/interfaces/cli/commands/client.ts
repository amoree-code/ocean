import { recordSynced } from "@ocean/core/shared/visibility.js";
import { repairClients } from "../../../application/clients/clients.js";
import { syncCharterCopies } from "../../../application/integrations/charter-copies.js";
import { configureClaudeCodeWrapper } from "../../../application/integrations/claude-vscode.js";
import { repairEngineEntries } from "../../../application/integrations/engine-entry-repair.js";
import { autoSyncSkills } from "../../../application/integrations/skill-auto-sync.js";
import { syncSkillFilter } from "../../../application/integrations/skill-filter.js";
import { defaultWrapperManager } from "../../../composition/runtime.js";
import {
  ensureService,
  restartService,
} from "../../../infrastructure/process/service.js";
import { loadProviderRegistry } from "../../../infrastructure/providers/provider-registry.js";
import {
  registerProvider,
  setProviderEnabled,
  syncProviderWrappers,
  wrapperDoctor,
  wrapperStatus,
} from "../../../infrastructure/wrappers/wrapper-manager.js";
import { runClientTestCommand } from "../client-test-command.js";
import { intercept } from "../intercept-command.js";
import { manageClients } from "../onboard-command.js";

export async function commandClient(): Promise<void> {
  const action = process.argv[3] ?? "list";
  if (action === "list") {
    console.log(JSON.stringify(loadProviderRegistry(), null, 2));
  } else if (action === "open") {
    const provider = process.argv[4];
    if (!provider) {
      console.error("Usage: ocean client open <provider> [provider-args]");
      process.exitCode = 1;
    } else {
      // After `--`, arguments go to the provider untouched (a help flag before it is Ocean's).
      const rest = process.argv.slice(5);
      const separator = rest.indexOf("--");
      const providerArgs = separator >= 0 ? rest.slice(0, separator) : rest;
      const passed = separator >= 0 ? rest.slice(separator + 1) : [];
      const taskIndex = providerArgs.indexOf("--task");
      const handoffIndex = providerArgs.indexOf("--handoff");
      const taskId = taskIndex >= 0 ? providerArgs[taskIndex + 1] : undefined;
      const handoffId =
        handoffIndex >= 0 ? providerArgs[handoffIndex + 1] : undefined;
      const metadataFlags = new Set<number>();
      if (taskIndex >= 0) {
        metadataFlags.add(taskIndex);
        metadataFlags.add(taskIndex + 1);
      }
      if (handoffIndex >= 0) {
        metadataFlags.add(handoffIndex);
        metadataFlags.add(handoffIndex + 1);
      }
      process.exitCode = await intercept(
        provider,
        [
          ...providerArgs.filter((_, index) => !metadataFlags.has(index)),
          ...passed,
        ],
        {
          entryPoint: "interactive-managed",
          controlLevel: "managed-partial",
          taskId,
          handoffId,
        },
      );
    }
  } else if (action === "sync") {
    const result = await syncProviderWrappers();
    // Runs at every session start (the SessionStart hook calls `client sync`), so an edit
    // to core.md reaches the clients that carry a copy without a manual step.
    const charter = await syncCharterCopies();
    const skillFilter = await syncSkillFilter();
    // A skill made or installed reaches every client at the next session start.
    const skills = await autoSyncSkills();
    const engineEntries = await repairEngineEntries();
    // T-305: a repointed service start file only takes effect once the service restarts.
    const service = engineEntries.some(
      (repair) => repair.kind === "service" && repair.status === "updated",
    )
      ? await restartService()
      : await ensureService();
    // T-296: re-applies the `ocean` entry only for clients the owner approved with
    // `ocean clients apply --yes`; never a client that was not approved.
    const clients = await repairClients().catch((error: unknown) => ({
      error: error instanceof Error ? error.message : String(error),
    }));
    // T-328 phase 3: status lines show `synced <age>` from this stamp.
    await recordSynced();
    console.log(
      JSON.stringify(
        {
          directory: result.directory,
          providers: result.providers,
          charter,
          skillFilter,
          skills,
          engineEntries,
          service,
          clients,
        },
        null,
        2,
      ),
    );
  } else if (action === "register") {
    const id = process.argv[4];
    const provider = await registerProvider(
      id ?? "",
      process.argv[5] ?? id ?? "",
    );
    console.log(JSON.stringify(provider, null, 2));
  } else if (action === "enable" || action === "disable") {
    const id = process.argv[4];
    if (!id) {
      console.error(`Usage: ocean client ${action} <provider>`);
      process.exitCode = 1;
    } else {
      const provider = await setProviderEnabled(id, action === "enable");
      console.log(JSON.stringify(provider, null, 2));
    }
  } else if (action === "manage") {
    await manageClients();
  } else if (action === "doctor") {
    const findings = await wrapperDoctor(process.argv[4]);
    if (findings.length) {
      findings.forEach((finding) => {
        console.error(`NOT READY: ${finding}`);
      });
      process.exitCode = 1;
    } else {
      console.log(
        "PROVEN: Ocean wrappers are configured and provider binaries resolve outside the shim directory.",
      );
    }
  } else if (action === "status") {
    console.log(JSON.stringify(await wrapperStatus(), null, 2));
  } else if (action === "vscode-wrapper") {
    const settingsIndex = process.argv.indexOf("--settings");
    const settingsPath =
      settingsIndex >= 0 ? process.argv[settingsIndex + 1] : undefined;
    console.log(
      JSON.stringify(
        await configureClaudeCodeWrapper(
          defaultWrapperManager,
          settingsPath,
          process.argv.includes("--apply"),
        ),
        null,
        2,
      ),
    );
  } else if (action === "test") {
    const provider =
      process.argv[4] === "--json" ? "" : (process.argv[4] ?? "");
    await runClientTestCommand(provider, process.argv.includes("--json"));
  } else {
    console.error(
      "Usage: ocean client list|status|test [provider] [--json]|open <provider> [provider-args]|vscode-wrapper [--settings <path>] [--apply]|sync|register <id> [command]|enable <id>|disable <id>|manage|doctor [absolute-provider-path]",
    );
    process.exitCode = 1;
  }
}
