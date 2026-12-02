import { randomUUID } from "node:crypto";
import {
  profileCatalog,
  sessionProfile,
} from "@ocean/core/profiles/session-profile.js";
import { oceanRoot } from "@ocean/core/shared/paths.js";
import type { EventHub } from "@ocean/services/api/events.js";
import type { ApiRoute } from "@ocean/services/api/server.js";
import { runAgent } from "@ocean/work/runs/run-agent.js";
import { openSessionStoreReadOnly } from "@ocean/work/sessions/session-store.js";
import { listTasksForFolder } from "@ocean/work/tasks/list-tasks.js";
import { createGatewayHandler } from "../../../application/gateway/webhook-gateway.js";
import {
  GROUPS,
  type GroupBy,
} from "../../../application/spend/claude-spend.js";
import { defaultAgentRuntime } from "../../../composition/runtime.js";
import { serviceStatus } from "../../../infrastructure/process/service.js";
import { costReport } from "../cost-command.js";
import { readSavedHealth } from "../health/health-report.js";

// The local API's routes (T-344, 3d): every read route answers from the data the CLI already
// reads; the two act routes need `act` scope and an explicit approval. Queue and actions answer
// empty until the proposal queue exists (Phase 4), so a client can already call them.

const ok = (body: unknown) => ({ status: 200, body });
const bad = (status: number, error: string, extra: object = {}) => ({
  status,
  body: { error, ...extra },
});

const PROMPT_MAX = 8_000;
const ASK_TIMEOUT_MS = 15 * 60_000;

function intParam(
  value: string | null,
  fallback: number,
  min: number,
  max: number,
): number | null {
  if (value === null) return fallback;
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max
    ? number
    : null;
}

async function sessions(query: URLSearchParams) {
  const limit = intParam(query.get("limit"), 50, 1, 200);
  if (limit === null) return bad(400, "limit must be 1-200");
  const status = query.get("status");
  let store: Awaited<ReturnType<typeof openSessionStoreReadOnly>>;
  try {
    store = await openSessionStoreReadOnly();
  } catch {
    return ok({ sessions: [] });
  }
  try {
    return ok({
      sessions: store
        .list()
        .filter((session) => !status || session.status === status)
        .slice(0, limit)
        .map((session) => ({
          sessionId: session.sessionId,
          title: session.title,
          taskId: session.taskId,
          provider: session.provider,
          profile: session.profile,
          status: session.status,
          projectId: session.projectId,
          nextAction: session.nextAction,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
        })),
    });
  } finally {
    store.close();
  }
}

async function ask(body: unknown, caller: string) {
  const input = (body ?? {}) as {
    prompt?: unknown;
    profile?: unknown;
    approved?: unknown;
  };
  if (typeof input.prompt !== "string" || !input.prompt.trim())
    return bad(400, "prompt is required");
  if (input.prompt.length > PROMPT_MAX) return bad(413, "Prompt too large");
  if (input.profile !== undefined && typeof input.profile !== "string")
    return bad(400, "profile must be a profile name");
  const cwd = oceanRoot();
  const routed = input.profile
    ? { primary: input.profile, why: ["named by the caller"] }
    : await sessionProfile({ cwd, prompt: input.prompt });
  const profile = routed.primary;
  try {
    await defaultAgentRuntime.loadProfile(profile);
  } catch {
    return bad(400, "Invalid profile");
  }
  // The same rule as a scheduled or gateway run: nothing runs on a bare request. Without
  // `approved: true` the caller learns which profile would run and why.
  if (input.approved !== true)
    return bad(428, "Approval required: resend with approved: true", {
      profile,
      why: routed.why,
    });
  const sessionId = randomUUID();
  const session = await runAgent(
    {
      sessionId,
      profileName: profile,
      prompt: input.prompt,
      cwd,
      actor: `api:${caller}`,
      runContract: {
        runId: `api-${sessionId}`,
        sessionId,
        profile,
        workingDirectory: cwd,
        allowedTools: [],
        deniedTools: [],
        stopConditions: ["task complete", "missing input", "budget exhausted"],
        approval: { required: true, approved: true },
        budget: {
          timeoutMs: ASK_TIMEOUT_MS,
          maxAttempts: 1,
          maxOutputBytes: 1_000_000,
        },
      },
    },
    defaultAgentRuntime,
  );
  return ok({ sessionId: session.sessionId, status: session.status, profile });
}

export function apiRoutes(options: {
  events: EventHub;
  gatewayToken?: string;
}): ApiRoute[] {
  const routes: ApiRoute[] = [
    {
      method: "GET",
      path: "/status",
      scope: "read",
      handler: async () => {
        const saved = await readSavedHealth();
        return ok({
          service: await serviceStatus(),
          health: saved
            ? {
                day: saved.day,
                status: saved.report.status,
                counts: saved.report.counts,
                generatedAt: saved.report.generatedAt,
              }
            : null,
        });
      },
    },
    {
      method: "GET",
      path: "/health",
      scope: "read",
      handler: async () => {
        const saved = await readSavedHealth();
        return saved
          ? ok(saved)
          : bad(404, "No health report yet: run ocean health check");
      },
    },
    {
      method: "GET",
      path: "/profiles",
      scope: "read",
      handler: async () => ok(await profileCatalog()),
    },
    {
      method: "GET",
      path: "/profiles/:id",
      scope: "read",
      handler: async ({ params }) => {
        const catalog = await profileCatalog();
        const found = catalog.profiles.find((item) => item.name === params.id);
        if (found) return ok(found);
        const broken = catalog.problems.find((item) => item.name === params.id);
        return broken
          ? bad(422, "Profile does not load", broken)
          : bad(404, "No such profile");
      },
    },
    {
      method: "GET",
      path: "/sessions",
      scope: "read",
      handler: ({ query }) => sessions(query),
    },
    {
      method: "GET",
      path: "/tasks",
      scope: "read",
      handler: async ({ query }) => {
        try {
          return ok(
            await listTasksForFolder({
              cwd: oceanRoot(),
              project: query.get("project") ?? undefined,
              state: query.get("state") ?? undefined,
            }),
          );
        } catch (error) {
          return bad(
            404,
            error instanceof Error ? error.message : "No such project",
          );
        }
      },
    },
    {
      method: "GET",
      path: "/cost",
      scope: "read",
      handler: async ({ query }) => {
        const days = intParam(query.get("days"), 7, 1, 366);
        const by = query.get("by") ?? "day";
        if (days === null) return bad(400, "days must be 1-366");
        if (!GROUPS.includes(by as GroupBy))
          return bad(400, `by must be one of ${GROUPS.join(", ")}`);
        return ok(await costReport(days, by as GroupBy));
      },
    },
    // Phase 4 fills these; empty lists mean "none yet", not "unsupported".
    {
      method: "GET",
      path: "/queue",
      scope: "read",
      handler: () => ok({ items: [] }),
    },
    {
      method: "GET",
      path: "/actions",
      scope: "read",
      handler: () => ok({ items: [] }),
    },
    {
      method: "POST",
      path: "/events/test",
      scope: "act",
      handler: ({ caller }) => {
        options.events.publish({
          type: "test",
          data: { at: new Date().toISOString(), by: caller },
        });
        return ok({ published: "test", listeners: options.events.listeners() });
      },
    },
    {
      method: "POST",
      path: "/ask",
      scope: "act",
      handler: ({ body, caller }) => ask(body, caller),
    },
  ];
  // The webhook gateway keeps its own tokens and its profile scopes: `own` auth.
  if (options.gatewayToken) {
    const gateway = createGatewayHandler(
      options.gatewayToken,
      oceanRoot(),
      defaultAgentRuntime,
    );
    routes.push({
      method: "POST",
      path: "/webhook",
      scope: "own",
      handler: async ({ body, token }) => {
        const result = await gateway(body, token);
        return {
          status: result.status,
          body: result.body,
          contentType: result.status === 200 ? "application/json" : undefined,
        };
      },
    });
  }
  return routes;
}
