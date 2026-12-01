import { oceanEnv, oceanRoot } from "@ocean/core/shared/paths.js";
import { createWebhookGateway } from "../../../application/gateway/webhook-gateway.js";
import { defaultAgentRuntime } from "../../../composition/runtime.js";

export async function commandGateway(): Promise<void> {
  const port = Number(oceanEnv("GATEWAY_PORT") ?? 8787);
  const token = oceanEnv("GATEWAY_TOKEN");
  if (!token) {
    console.error("OCEAN_GATEWAY_TOKEN is required");
    process.exitCode = 1;
  } else {
    const server = createWebhookGateway(
      oceanRoot(),
      token,
      defaultAgentRuntime,
    );
    server.listen(port, "127.0.0.1", () =>
      console.log(`Ocean webhook gateway listening on 127.0.0.1:${port}`),
    );
  }
}
