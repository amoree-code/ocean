import { createServer, type Server } from "node:http";
import { recordMcpCall } from "../call-ledger.js";
import type { OceanMcpPorts } from "../ocean-server.js";
import { handleRemoteRequest } from "./remote-handler.js";
import { readRemoteConfig, verifyRemoteToken } from "./remote-store.js";

// The streamable-HTTP endpoint (JSON responses only, no streaming, no session state). It binds
// loopback and nothing else: reaching it from claude.ai takes a tunnel the owner runs. Every
// request is checked in this order: off switch (read from disk each time, so `off` is instant),
// path, browser Origin, method, token, body size.

const REMOTE_PATH = "/mcp";
const MAX_BODY_BYTES = 256 * 1024;
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
// Bad tokens past this many a minute are answered 429 before any hashing; a valid token is
// never throttled, so a guessing run cannot lock the owner out.
const BAD_TOKENS_PER_MINUTE = 30;
const LEDGER_AUTH_FAILURE_EVERY_MS = 60_000;

function send(
  response: import("node:http").ServerResponse,
  status: number,
  body?: unknown,
  headers: Record<string, string> = {},
): void {
  const text = body === undefined ? "" : JSON.stringify(body);
  response.writeHead(status, {
    "Cache-Control": "no-store",
    ...(text ? { "Content-Type": "application/json" } : {}),
    ...headers,
  });
  response.end(text);
}

export type RemoteServer = {
  server: Server;
  port: number;
  close: () => Promise<void>;
};

export async function startRemoteServer(options: {
  ports: OceanMcpPorts;
  port?: number;
  host?: string;
}): Promise<RemoteServer> {
  const host = options.host ?? "127.0.0.1";
  if (!LOOPBACK.has(host))
    throw new Error(
      "The remote MCP server listens on loopback only; reach it through a tunnel",
    );
  const port = options.port ?? (await readRemoteConfig()).port;
  let windowStart = 0;
  let bad = 0;
  let lastLedger = 0;

  const server = createServer((request, response) => {
    void serve(request, response).catch(() => {
      if (!response.headersSent) send(response, 500, { error: "server error" });
      else response.end();
    });
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;

  async function serve(
    request: import("node:http").IncomingMessage,
    response: import("node:http").ServerResponse,
  ): Promise<void> {
    if (!(await readRemoteConfig()).enabled)
      return send(response, 503, { error: "remote MCP is off" });
    if ((request.url ?? "").split("?")[0] !== REMOTE_PATH)
      return send(response, 404, { error: "not found" });
    // A browser sends Origin; a connector's server does not. Refusing it blocks a web page
    // reaching this loopback port (DNS rebinding) whatever token it holds.
    if (request.headers.origin !== undefined)
      return send(response, 403, { error: "browser requests are refused" });
    if (request.method !== "POST")
      return send(response, 405, { error: "POST only" }, { Allow: "POST" });
    if ((request.url ?? "").includes("?"))
      return send(response, 400, { error: "no query string" });

    const now = Date.now();
    if (now - windowStart > 60_000) {
      windowStart = now;
      bad = 0;
    }
    const header = request.headers.authorization ?? "";
    const presented = /^Bearer ([\w.~+/=-]+)$/.exec(header)?.[1];
    const caller =
      bad >= BAD_TOKENS_PER_MINUTE || !presented
        ? null
        : await verifyRemoteToken(presented);
    if (!caller) {
      if (bad >= BAD_TOKENS_PER_MINUTE)
        return send(response, 429, { error: "too many attempts" });
      bad += 1;
      if (now - lastLedger > LEDGER_AUTH_FAILURE_EVERY_MS) {
        lastLedger = now;
        await recordMcpCall("remote/unauthenticated", "auth", false);
      }
      return send(
        response,
        401,
        { error: "unauthorized" },
        { "WWW-Authenticate": "Bearer" },
      );
    }

    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY_BYTES) {
        send(response, 413, { error: "body too large" });
        request.destroy();
        return;
      }
      chunks.push(chunk as Buffer);
    }
    let message: unknown;
    try {
      message = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return send(response, 400, {
        jsonrpc: "2.0",
        error: { code: -32700, message: "Parse error" },
      });
    }
    if (!message || typeof message !== "object" || Array.isArray(message))
      return send(response, 400, {
        jsonrpc: "2.0",
        error: { code: -32600, message: "One JSON-RPC message per request" },
      });
    const reply = await handleRemoteRequest(
      message as Record<string, unknown>,
      { name: caller.name, scope: caller.scope },
      options.ports,
    );
    if (!reply) return send(response, 202);
    return send(response, 200, reply);
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  return {
    server,
    port: typeof address === "object" && address ? address.port : port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
