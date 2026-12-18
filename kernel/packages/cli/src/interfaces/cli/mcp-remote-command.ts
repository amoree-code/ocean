import type { OceanMcpPorts } from "@ocean/services/integrations/mcp/ocean-server.js";
import { startRemoteServer } from "@ocean/services/integrations/mcp/remote/remote-http.js";
import {
  createRemoteToken,
  type RemoteScope,
  readRemoteConfig,
  readRemoteTokens,
  revokeAllRemoteTokens,
  revokeRemoteToken,
  TOKEN_DEFAULT_DAYS,
  writeRemoteConfig,
} from "@ocean/services/integrations/mcp/remote/remote-store.js";

// `ocean mcp remote`: the owner's controls for the remote MCP server (off by default). The
// server only answers while `on`, and `off` takes effect on the next request, no restart.

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function status(json: boolean): Promise<void> {
  const config = await readRemoteConfig();
  const now = Date.now();
  const tokens = (await readRemoteTokens()).map((token) => ({
    name: token.name,
    scope: token.scope,
    expiresAt: token.expiresAt,
    expired: Date.parse(token.expiresAt) <= now,
  }));
  if (json) {
    console.log(JSON.stringify({ ...config, tokens }, null, 2));
    return;
  }
  console.log(
    `remote MCP: ${config.enabled ? "ON" : "off"} (port ${config.port}, loopback only)`,
  );
  if (!tokens.length) console.log("tokens: none");
  for (const token of tokens)
    console.log(
      `token ${token.name}: ${token.scope}, ${token.expired ? "EXPIRED" : "expires"} ${token.expiresAt.slice(0, 10)}`,
    );
}

async function tokenCommand(args: string[]): Promise<void> {
  const action = args[0];
  if (action === "create") {
    const name = flag(args, "--name");
    const scope = flag(args, "--scope") ?? "read";
    if (!name || (scope !== "read" && scope !== "propose"))
      throw new Error(
        "Usage: ocean mcp remote token create --name <name> [--scope read|propose] [--days <n>]",
      );
    const days = flag(args, "--days");
    const { token, entry } = await createRemoteToken({
      name,
      scope: scope as RemoteScope,
      days: days === undefined ? undefined : Number(days),
    });
    console.log(
      `Token ${entry.name} (${entry.scope}), expires ${entry.expiresAt.slice(0, 10)}. Shown once; only its hash is stored:`,
    );
    console.log(`\n${token}\n`);
    console.log(
      "In claude.ai: Customize → Connectors → Add custom connector → your tunnel URL ending in /mcp → request header `Authorization` = `Bearer <the token>`.",
    );
    return;
  }
  if (action === "list") return status(false);
  if (action === "revoke" && args[1]) {
    console.log(
      (await revokeRemoteToken(args[1]))
        ? `Revoked ${args[1]}.`
        : `No token named ${args[1]}.`,
    );
    return;
  }
  throw new Error(
    `Usage: ocean mcp remote token create|list|revoke <name> (lifetime default ${TOKEN_DEFAULT_DAYS} days)`,
  );
}

export async function runMcpRemoteCommand(
  args: string[],
  ports: OceanMcpPorts,
): Promise<void> {
  const action = args[0] ?? "status";
  if (action === "status") return status(args.includes("--json"));
  if (action === "on") {
    const config = await writeRemoteConfig({ enabled: true });
    console.log(
      `Remote MCP is ON. It answers only while \`ocean mcp remote serve\` runs (127.0.0.1:${config.port}) and only to a valid token.`,
    );
    return;
  }
  if (action === "off") {
    await writeRemoteConfig({ enabled: false });
    const revoked = args.includes("--revoke-all")
      ? await revokeAllRemoteTokens()
      : 0;
    console.log(
      `Remote MCP is off${revoked ? `; ${revoked} token(s) revoked` : ""}. A running server refuses the next request.`,
    );
    return;
  }
  if (action === "token") return tokenCommand(args.slice(1));
  if (action === "serve") {
    const port = flag(args, "--port");
    const running = await startRemoteServer({
      ports,
      port: port === undefined ? undefined : Number(port),
    });
    const config = await readRemoteConfig();
    console.log(
      `Ocean remote MCP listening on http://127.0.0.1:${running.port}/mcp (${config.enabled ? "ON" : "off: answers 503 until `ocean mcp remote on`"}). Point your tunnel here; Ctrl-C stops it.`,
    );
    const stop = () => void running.close().then(() => process.exit(0));
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    await new Promise<void>(() => {});
    return;
  }
  throw new Error(
    "Usage: ocean mcp remote status [--json] | on | off [--revoke-all] | token create|list|revoke | serve [--port <n>]",
  );
}
