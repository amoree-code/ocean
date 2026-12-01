import { oceanEnv } from "@ocean/core/shared/paths.js";
import {
  restartService,
  runService,
} from "../../../infrastructure/process/service.js";
import { commandGateway } from "./gateway.js";

export async function commandService(): Promise<void> {
  // `service webhook` serves the local webhook gateway (was `gateway`).
  if (process.argv[3] === "webhook") return commandGateway();
  // `ocean service restart` (T-307): a new build reaches the service without unloading it.
  if (process.argv[3] === "restart") {
    const restarted = await restartService({ reload: false });
    console.log(JSON.stringify({ service: restarted }, null, 2));
    if (typeof restarted === "object") process.exitCode = 1;
    return;
  }
  const shutdownAfterMs = Number(oceanEnv("SERVICE_TEST_SHUTDOWN_MS"));
  await runService(
    Number.isFinite(shutdownAfterMs) && shutdownAfterMs > 0
      ? shutdownAfterMs
      : undefined,
  );
}
