import { oceanEnv } from "@ocean/core/shared/paths.js";
import { apiToken } from "../../../infrastructure/api/token-store.js";
import {
  restartService,
  runService,
  serviceStatus,
} from "../../../infrastructure/process/service.js";
import { startApiServer } from "../api/start.js";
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
  // `ocean service status` asks the service manager; it never starts a runtime.
  if (process.argv[3] === "status") {
    console.log(JSON.stringify(await serviceStatus(), null, 2));
    return;
  }
  // `ocean service token` prints the local API token, for a client that has no keychain access.
  if (process.argv[3] === "token") {
    console.log((await apiToken()).token);
    return;
  }
  if (process.argv[3]) {
    console.error(
      `Unknown service command: ${process.argv[3]}. Use: ocean service [status | restart | token | webhook]`,
    );
    process.exitCode = 1;
    return;
  }
  const shutdownAfterMs = Number(oceanEnv("SERVICE_TEST_SHUTDOWN_MS"));
  await runService(
    Number.isFinite(shutdownAfterMs) && shutdownAfterMs > 0
      ? shutdownAfterMs
      : undefined,
    { startApi: startApiServer },
  );
}
