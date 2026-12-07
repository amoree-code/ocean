import {
  listLessons,
  readLesson,
  setLessonStatus,
} from "@ocean/brain/memory/lessons.js";
import {
  ConnectorHub,
  connectorsForProfile,
} from "@ocean/connect/connectors/connector-hub.js";
import {
  type Composio,
  composioCli,
  composioConnected,
  composioLink,
  readMisses,
  suggestionsFrom,
} from "@ocean/connect/connectors/connector-misses.js";
import { marketplacePaths } from "@ocean/connect/install/default-marketplace.js";
import {
  readGatewayAccess,
  updateGatewayAccess,
} from "@ocean/connect/mcp/mcp-gateway.js";
import type { ConnectorEntry } from "@ocean/core/domain/connector-entry.js";
import { profileCatalog } from "@ocean/core/profiles/session-profile.js";
import type { ApiRoute } from "@ocean/services/api/server.js";
import {
  type ClientEnv,
  defaultClientEnv,
  gatewayDefault,
  planClients,
  readGatewayClients,
  recordVerification,
  removeOceanEntries,
  setGatewayClient,
  verifyClient,
} from "../../../application/clients/clients.js";
import {
  connectClient,
  disconnectClient,
  previewConnect,
  previewDisconnect,
  readClientStatus,
  undoClientBatch,
} from "../../../application/clients/connect.js";
import { planDesktopWatcher } from "../../../application/clients/desktop-watcher.js";
import { removeOceanHooks } from "../../../application/clients/hooks.js";
import { CLIENT_ADAPTERS } from "../../../application/clients/registry.js";
import {
  AUTH_HELP,
  connectorsDir,
  signedInHere,
} from "../connectors-command.js";
import { mcpStatus } from "../mcp-status-command.js";

// The AI tools routes (T-349): clients, connectors, MCP servers and lessons, read from the same
// functions as the CLI. A change to another tool's config needs `confirmed: true`; without it
// the answer (428) lists what would change, the way /tasks and /ask ask first. Installing,
// updating and removing software stays in the CLI.

const ok = (body: unknown) => ({ status: 200, body });
const bad = (status: number, error: string, extra: object = {}) => ({
  status,
  body: { error, ...extra },
});

const SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9._@/-]{0,127}$/;
const LESSON_BODY_MAX = 2000;

const field = (body: unknown, name: string) =>
  (body as Record<string, unknown> | null | undefined)?.[name];

// Every profile that uses a connector: the ones the entry lists and the ones whose own
// `connectors:` names it, once each.
export function connectorUsers(
  row: ConnectorEntry,
  profiles: { name: string; connectors: string[] }[],
): string[] {
  const users = new Set(row.profiles);
  for (const profile of profiles)
    if (connectorsForProfile([row], profile).length) users.add(profile.name);
  return [...users].sort();
}

// Apps a call failed on for want of a sign-in, kept only while Composio itself says there is no
// active connection. Unknown is left out, like any other gap.
async function connectorSuggestions(composio: Composio) {
  const asked = suggestionsFrom(await readMisses()).slice(0, 5);
  const states = await Promise.all(
    asked.map((item) => composioConnected(item.toolkit, composio)),
  );
  return asked.filter((_item, index) => states[index] === false);
}

const known = (id: string) => CLIENT_ADAPTERS.some((item) => item.id === id);

async function listClients(env: () => ClientEnv, injected: boolean) {
  const at = env();
  const report = await readClientStatus(7, injected ? at : undefined);
  const plans = await planClients(at);
  const gateway = readGatewayClients();
  const watchers = await planDesktopWatcher({ env: at });
  // Clients holding anything of Ocean's, current or not: what a disconnect would remove.
  const dry = { env: at, dryRun: true };
  const wired = new Set(
    [
      ...(await removeOceanEntries(dry)).removed,
      ...(await removeOceanHooks(dry)).removed,
    ].map((item) => item.split(":")[0]),
  );
  return {
    window: report.window,
    summary: report.summary,
    gatewayDefault: gatewayDefault(),
    clients: report.clients.map((row) => {
      const plan = plans.find((item) => item.client === row.client);
      return {
        ...row,
        notes:
          plan?.status === "manual" && plan.reason
            ? [...row.notes, plan.reason]
            : row.notes,
        status: plan?.status ?? "unknown",
        file: plan?.file ?? null,
        gateway: gateway.has(row.client),
        wired: wired.has(row.client),
        // The chat watcher's state, null when the client has none.
        watcher:
          watchers.find((item) => item.client === row.client)?.status ?? null,
      };
    }),
  };
}

export function aiToolsRoutes(
  options: { clientEnv?: () => ClientEnv; composio?: Composio } = {},
): ApiRoute[] {
  const composio = options.composio ?? composioCli;
  const injected = Boolean(options.clientEnv);
  const env = options.clientEnv ?? defaultClientEnv;
  // The real environment is left to each writer, which then refuses a temporary engine.
  const writeEnv = () => (injected ? env() : undefined);

  // 404 for an id no adapter has, so no route writes for a made-up client.
  const forClient =
    (
      handler: (id: string, body: unknown) => Promise<ReturnType<typeof ok>>,
    ): ApiRoute["handler"] =>
    ({ params, body }) =>
      known(params.id) ? handler(params.id, body) : bad(404, "No such client");

  const change = (action: "enable" | "disable") =>
    forClient(async (id, body) => {
      const preview =
        action === "enable"
          ? await previewConnect(id, env())
          : await previewDisconnect(id, env());
      if (field(body, "confirmed") !== true)
        return bad(428, "Confirm to change this client", {
          client: id,
          action,
          ...preview,
        });
      try {
        return ok(
          action === "enable"
            ? await connectClient(id, writeEnv())
            : await disconnectClient(id, writeEnv()),
        );
      } catch (error) {
        return bad(
          409,
          error instanceof Error ? error.message : "Could not change it",
        );
      }
    });

  return [
    {
      method: "GET",
      path: "/clients",
      scope: "read",
      handler: async () => ok(await listClients(env, injected)),
    },
    {
      method: "GET",
      path: "/clients/:id",
      scope: "read",
      handler: forClient(async (id) => {
        const row = (await listClients(env, injected)).clients.find(
          (item) => item.client === id,
        );
        if (!row) return bad(404, "That client is not installed");
        const access = await readGatewayAccess(
          marketplacePaths().gatewayAccess,
        );
        return ok({
          ...row,
          servers: access.clients[id] ?? {},
          enable: await previewConnect(id, env()),
          disable: await previewDisconnect(id, env()),
        });
      }),
    },
    {
      method: "POST",
      path: "/clients/:id/enable",
      scope: "act",
      handler: change("enable"),
    },
    {
      method: "POST",
      path: "/clients/:id/disable",
      scope: "act",
      handler: change("disable"),
    },
    {
      method: "POST",
      path: "/clients/:id/test",
      scope: "act",
      handler: forClient(async (id) => {
        const check = await verifyClient(id, env());
        await recordVerification(id, check.ok);
        return ok(check);
      }),
    },
    {
      // Records the choice only; enabling the client then rewires its config.
      method: "POST",
      path: "/clients/:id/gateway",
      scope: "act",
      handler: forClient(async (id, body) => {
        const on = field(body, "on");
        if (typeof on !== "boolean")
          return bad(400, "on must be true or false");
        await setGatewayClient(id, on);
        return ok({ client: id, gateway: on });
      }),
    },
    ...(["allow", "deny", "unset"] as const).map(
      (rule): ApiRoute => ({
        method: "POST",
        path: `/clients/:id/servers/:server/${rule}`,
        scope: "act",
        handler: ({ params }) => {
          if (!known(params.id)) return bad(404, "No such client");
          if (!SERVER_NAME.test(params.server))
            return bad(400, "Invalid server name");
          return updateGatewayAccess(
            marketplacePaths().gatewayAccess,
            params.id,
            params.server,
            rule,
          ).then((access) =>
            ok({ client: params.id, servers: access.clients[params.id] ?? {} }),
          );
        },
      }),
    ),
    {
      method: "POST",
      path: "/clients/restore",
      scope: "act",
      handler: async ({ body }) => {
        const batch = field(body, "batch");
        if (typeof batch !== "string" || !batch)
          return bad(400, "batch is required");
        const result = await undoClientBatch(batch, writeEnv());
        return result ? ok(result) : bad(404, "No such change to undo");
      },
    },
    {
      method: "GET",
      path: "/connectors",
      scope: "read",
      handler: async () => {
        const { rows, invalid } = await new ConnectorHub(
          connectorsDir(),
        ).list();
        const { profiles } = await profileCatalog();
        return ok({
          connectors: rows.map((row) => ({
            id: row.id,
            title: row.title,
            kind: row.kind,
            source: row.source,
            origin: row.origin,
            auth: row.auth.type,
            // null: not checkable here (the sign-in sits with the provider).
            signedIn: signedInHere(row) ?? null,
            signIn: AUTH_HELP[row.auth.type](row),
            risk: row.risk ?? null,
            profiles: row.profiles,
            usedBy: connectorUsers(row, profiles),
          })),
          invalid,
          suggestions: await connectorSuggestions(composio),
        });
      },
    },
    {
      // Only for an app a call already failed on, so no route links a made-up toolkit.
      method: "POST",
      path: "/connectors/:toolkit/link",
      scope: "act",
      handler: async ({ params, body }) => {
        const misses = await readMisses();
        if (!misses.some((miss) => miss.toolkit === params.toolkit))
          return bad(404, "Nothing asked for that app");
        if (field(body, "confirmed") !== true)
          return bad(428, "Confirm to open the sign-in", {
            toolkit: params.toolkit,
          });
        try {
          return ok({
            toolkit: params.toolkit,
            url: await composioLink(params.toolkit, composio),
          });
        } catch {
          return bad(502, "Composio could not start the sign-in");
        }
      },
    },
    {
      method: "GET",
      path: "/mcp",
      scope: "read",
      handler: async () => ok(await mcpStatus()),
    },
    {
      method: "GET",
      path: "/skills",
      scope: "read",
      handler: async () => {
        const catalog = await profileCatalog();
        const used = new Map<string, string[]>();
        for (const profile of catalog.profiles)
          for (const skill of profile.skills)
            used.set(skill, [...(used.get(skill) ?? []), profile.name]);
        return ok({
          skills: [...used]
            .map(([name, profiles]) => ({ name, profiles }))
            .sort((a, b) => a.name.localeCompare(b.name)),
          lessons: (await listLessons({})).map((lesson) => ({
            id: lesson.id,
            title: lesson.title,
            status: lesson.status,
            body: lesson.body.slice(0, LESSON_BODY_MAX),
          })),
        });
      },
    },
    {
      method: "POST",
      path: "/skills/:id/review",
      scope: "act",
      handler: async ({ params, body }) => {
        const verdict = field(body, "verdict");
        if (verdict !== "promoted" && verdict !== "rejected")
          return bad(400, "verdict must be promoted or rejected");
        if (!(await readLesson(params.id).catch(() => null)))
          return bad(404, "No such lesson");
        const status = verdict === "promoted" ? "active" : "retired";
        await setLessonStatus(params.id, status);
        return ok({ id: params.id, status });
      },
    },
  ];
}
