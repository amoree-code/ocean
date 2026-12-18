import {
  mcpClientConfig,
  oceanMcpConfig,
  playwrightMcpConfig,
} from "@ocean/connect/mcp/mcp-connection.js";
import { GATEWAY_CAPABILITY } from "@ocean/connect/mcp/mcp-gateway.js";
import type { EmbedderPort } from "@ocean/core/domain/ports/embedder-port.js";
import { createMcpSessionRecorder } from "@ocean/services/integrations/mcp/mcp-session.js";
import {
  type OceanMcpPorts,
  runOceanMcpServer,
} from "@ocean/services/integrations/mcp/ocean-server.js";
import {
  MCP_ONLY_CLIENTS,
  mcpClientOf,
} from "../../../application/clients/registry.js";
import {
  defaultBrainIndexPort,
  defaultSessionStoreFactory,
  defaultWrapperManager,
} from "../../../composition/runtime.js";
import { createOllamaEmbedder } from "../../../infrastructure/providers/ollama-embedder.js";
import { runBrowserServiceCommand } from "../browser-service-command.js";
import { runMcpGatewayCommand } from "../mcp-gateway-command.js";
import { runMcpProbeCommand } from "../mcp-probe-command.js";
import { runMcpRemoteCommand } from "../mcp-remote-command.js";
import { runMcpStatusCommand } from "../mcp-status-command.js";

// brain_search over MCP uses vectors when the local embedder answers (T-307), and full text when
// it does not; a working embedder is kept, a failure is retried on the next search.
function mcpEmbedder(): () => Promise<EmbedderPort | null> {
  let ready: EmbedderPort | null = null;
  return async () => {
    if (!ready) ready = await createOllamaEmbedder().catch(() => null);
    return ready;
  };
}

function mcpPorts(): OceanMcpPorts {
  return {
    brainIndex: defaultBrainIndexPort,
    sessionStoreFactory: defaultSessionStoreFactory,
    wrapperManager: defaultWrapperManager,
    embedder: mcpEmbedder(),
  };
}

export async function commandMcp(): Promise<void> {
  const action = process.argv[3] ?? "config";
  if (action === "config")
    console.log(JSON.stringify(oceanMcpConfig(), null, 2));
  else if (action === "playwright-config")
    console.log(JSON.stringify(playwrightMcpConfig(), null, 2));
  else if (action === "gateway-config")
    console.log(JSON.stringify(mcpClientConfig(GATEWAY_CAPABILITY), null, 2));
  else if (action === "serve")
    await runOceanMcpServer({
      ...mcpPorts(),
      mcpSessions: createMcpSessionRecorder({
        openStore: defaultSessionStoreFactory,
        providerOf: (name) => {
          const id = mcpClientOf(name)?.id;
          return id && MCP_ONLY_CLIENTS.has(id) ? id : null;
        },
      }),
    });
  else if (action === "remote")
    await runMcpRemoteCommand(process.argv.slice(4), mcpPorts());
  else if (action === "gateway")
    await runMcpGatewayCommand(process.argv.slice(4));
  else if (action === "status")
    await runMcpStatusCommand(process.argv.slice(4));
  else if (action === "probe-client")
    await runMcpProbeCommand(process.argv.slice(4));
  else if (action === "browser-service")
    await runBrowserServiceCommand(process.argv[4] ?? "");
  else {
    console.error(
      "Usage: ocean mcp config|playwright-config|gateway-config|serve|remote|gateway|status [--check] [--json]|probe-client [report] [--log <file>]|browser-service uninstall",
    );
    process.exitCode = 1;
  }
}
