import {
  MEMORY_AUTHORITY_LINE,
  MemoryContractError,
} from "@ocean/core/domain/mcp/memory-contract.js";
import { redactKnownSecrets } from "@ocean/core/domain/redaction.js";
import { oceanRoot } from "@ocean/core/shared/paths.js";
import { recordMcpCall } from "../call-ledger.js";
import {
  callOceanToolAs,
  listOceanTools,
  type OceanMcpPorts,
} from "../ocean-server.js";
import { serverVersion } from "../server-version.js";
import type { RemoteScope } from "./remote-store.js";

// What a phone or cloud session may call. The list is the whole policy: a name not here is
// refused before the tool code runs, and `tools/list` shows only what the token's scope allows.
export const REMOTE_READ_TOOLS = [
  "brain_search",
  "brain_read",
  "brain_neighbors",
  "ocean_context",
  "ocean_policy",
  "ocean_tasks_list",
  "ocean_task_get",
  "ocean_projects_list",
  "ocean_queue_list",
  "ocean_ping",
] as const;
const REMOTE_PROPOSE_TOOLS = ["memory_propose"] as const;

function remoteToolNames(scope: RemoteScope): string[] {
  return scope === "propose"
    ? [...REMOTE_READ_TOOLS, ...REMOTE_PROPOSE_TOOLS]
    : [...REMOTE_READ_TOOLS];
}

// The only arguments each tool takes from a remote caller. Everything else is dropped, and
// `cwd` is never the caller's: a remote client has no folder, so every tool sees the workspace.
const ALLOWED_ARGS: Record<string, readonly string[]> = {
  brain_search: [
    "query",
    "limit",
    "types",
    "since",
    "asOf",
    "task",
    "branch",
    "project",
  ],
  brain_read: ["id", "path", "maxBytes"],
  brain_neighbors: ["id", "depth", "direction", "limit", "project"],
  ocean_context: ["project", "policy"],
  ocean_policy: ["name"],
  ocean_tasks_list: ["state", "project"],
  ocean_task_get: ["taskId", "project"],
  ocean_projects_list: [],
  ocean_queue_list: ["limit"],
  ocean_ping: [],
  memory_propose: ["content", "reason", "contradicts"],
};
const TAKES_CWD = new Set([
  "brain_search",
  "brain_neighbors",
  "ocean_context",
  "ocean_tasks_list",
  "ocean_task_get",
]);
// A remote caller cannot pick where a proposal goes: no target, project, kind or name, so
// nothing is ever filed or registered without the owner's review.
const REFUSED_PROPOSE_ARGS = ["target", "project", "kind", "name"];

const REMOTE_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const REMOTE_INSTRUCTIONS = [
  "Ocean is the user's own memory, reached remotely and read-only. It is the authority; this client's built-in memory is only a copy.",
  "Call brain_search before answering anything about the user's own world: their projects, code, tasks, people, past decisions or preferences, or words like my, our, last time, as before. Read hits with brain_read and cite the path.",
  'For "what is my active task", call ocean_tasks_list with state "active": it lists every project\'s tasks. brain_search covers global records and the workspace project; pass project (an id from ocean_projects_list) to search inside one project. Call ocean_context once at the start of a conversation.',
  'For "what is waiting for my approval", call ocean_queue_list: it only lists the queue. Approving or rejecting happens on the user\'s computer, never here.',
  "When the user states a decision, preference or correction and the memory_propose tool is listed, call it: it only queues a candidate for the user's review. Never store secrets.",
].join("\n");

type Request = {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
};
export type RemoteResponse = {
  jsonrpc: "2.0";
  id?: number | string | null;
  result?: unknown;
  error?: { code: number; message: string; data?: Record<string, unknown> };
};

export type RemoteCaller = { name: string; scope: RemoteScope };

// The authority line is shown once per token and initialize, like the stdio server does per
// connection; a bounded set so a long-running process holds nothing unbounded.
const authorityShown = new Set<string>();
const AUTHORITY_TOOLS = new Set(["brain_search", "brain_read"]);

function redactDeep(value: unknown): unknown {
  if (typeof value === "string") return redactKnownSecrets(value);
  if (Array.isArray(value)) return value.map(redactDeep);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactDeep(item)]),
    );
  return value;
}

function remoteToolList(scope: RemoteScope) {
  const allowed = new Set(remoteToolNames(scope));
  return listOceanTools()
    .filter((tool) => allowed.has(tool.name))
    .map((tool) => {
      const schema = tool.inputSchema as {
        properties?: Record<string, unknown>;
      } & Record<string, unknown>;
      const keep = new Set(ALLOWED_ARGS[tool.name] ?? []);
      const properties = Object.fromEntries(
        Object.entries(schema.properties ?? {}).filter(([key]) =>
          keep.has(key),
        ),
      );
      const proposeOnly =
        tool.name === "memory_propose"
          ? {
              description:
                "Call this when the user states something worth keeping across sessions (a decision, preference, correction, or project fact): it queues a candidate for the user's review; it is not memory until the user approves it. Optional reason. If it disagrees with a note in 02-personal/notes, pass that path as contradicts.",
              inputSchema: {
                ...schema,
                properties: {
                  ...properties,
                  content: { type: "string" },
                },
                required: ["content"],
              },
            }
          : { inputSchema: { ...schema, properties } };
      return { ...tool, ...proposeOnly };
    });
}

function failure(
  id: Request["id"],
  code: number,
  message: string,
  data?: Record<string, unknown>,
): RemoteResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: { code, message, ...(data ? { data } : {}) },
  };
}

export async function handleRemoteRequest(
  request: Request,
  caller: RemoteCaller,
  ports: OceanMcpPorts,
): Promise<RemoteResponse | null> {
  const client = `remote/${caller.name}`;
  const method = request.method ?? "";
  if (method.startsWith("notifications/")) return null;
  if (method === "initialize") {
    authorityShown.delete(caller.name);
    const asked = request.params?.protocolVersion;
    return {
      jsonrpc: "2.0",
      id: request.id,
      result: {
        protocolVersion:
          typeof asked === "string" && REMOTE_PROTOCOLS.includes(asked)
            ? asked
            : REMOTE_PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: {
          name: "ocean",
          title: "Ocean",
          version: await serverVersion(),
        },
        instructions: REMOTE_INSTRUCTIONS,
      },
    };
  }
  if (method === "ping") return { jsonrpc: "2.0", id: request.id, result: {} };
  if (method === "tools/list")
    return {
      jsonrpc: "2.0",
      id: request.id,
      result: { tools: remoteToolList(caller.scope) },
    };
  if (method !== "tools/call")
    return failure(request.id, -32601, "Unsupported MCP method");
  const name = request.params?.name;
  if (
    typeof name !== "string" ||
    !remoteToolNames(caller.scope).includes(name)
  ) {
    // The requested name is caller text, so it is not what gets logged.
    await recordMcpCall(client, "unknown", false);
    return failure(request.id, -32602, "Unknown MCP tool");
  }
  const given = (request.params?.arguments ?? {}) as Record<string, unknown>;
  const args: Record<string, unknown> = {};
  for (const key of ALLOWED_ARGS[name] ?? [])
    if (given[key] !== undefined) args[key] = given[key];
  // A task list from "/" is bound to no project, so it spans every project (the folder
  // convention of a client launched at the filesystem root); the other tools see the workspace.
  if (name === "ocean_tasks_list") args.cwd = "/";
  else if (TAKES_CWD.has(name)) args.cwd = oceanRoot();
  try {
    if (name === "memory_propose") {
      const refused = REFUSED_PROPOSE_ARGS.filter((key) => given[key]);
      if (refused.length)
        throw new MemoryContractError(
          "INVALID",
          `remote proposals take content, reason and contradicts only, not ${refused.join(", ")}`,
        );
      args.origin = "inferred";
    }
    const value = await callOceanToolAs(client, name, args, ports);
    const safe = redactDeep(value);
    const text = typeof safe === "string" ? safe : JSON.stringify(safe);
    const content: { type: "text"; text: string }[] = [{ type: "text", text }];
    if (AUTHORITY_TOOLS.has(name) && !authorityShown.has(caller.name)) {
      authorityShown.add(caller.name);
      content.push({ type: "text", text: MEMORY_AUTHORITY_LINE });
    }
    await recordMcpCall(client, name, true);
    return {
      jsonrpc: "2.0",
      id: request.id,
      result: {
        content,
        structuredContent: typeof safe === "string" ? { text: safe } : safe,
      },
    };
  } catch (error) {
    await recordMcpCall(client, name, false);
    return failure(
      request.id,
      -32000,
      redactKnownSecrets(
        error instanceof Error ? error.message : String(error),
      ),
      error instanceof MemoryContractError ? { code: error.code } : undefined,
    );
  }
}
