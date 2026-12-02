import { randomUUID } from "node:crypto";
import {
  profileCatalog,
  sessionProfile,
} from "@ocean/core/profiles/session-profile.js";
import { oceanRoot } from "@ocean/core/shared/paths.js";
import type { EventHub } from "@ocean/services/api/events.js";
import type { ApiRoute } from "@ocean/services/api/server.js";
import {
  listActions,
  listQueue,
  resolveQueued,
} from "@ocean/work/runs/decision/ledger.js";
import {
  liftProfile,
  pause,
  pauseState,
  resume,
} from "@ocean/work/runs/decision/pause.js";
import {
  answerRule,
  listRules,
  proposeRules,
} from "@ocean/work/runs/decision/rules.js";
import { performUndo } from "@ocean/work/runs/decision/undo.js";
import { runAgent } from "@ocean/work/runs/run-agent.js";
import {
  currentRun,
  listRuns,
  RUN_SOURCES,
  RUN_STATES,
  type RunSource,
  type RunState,
  runBoard,
} from "@ocean/work/runs/run-ledger.js";
import {
  openSessionStore,
  openSessionStoreReadOnly,
} from "@ocean/work/sessions/session-store.js";
import { listTasksForFolder } from "@ocean/work/tasks/list-tasks.js";
import { createGatewayHandler } from "../../../application/gateway/webhook-gateway.js";
import {
  GROUPS,
  type GroupBy,
} from "../../../application/spend/claude-spend.js";
import { spendCapStatus } from "../../../application/spend/spend-caps.js";
import { defaultAgentRuntime } from "../../../composition/runtime.js";
import { serviceStatus } from "../../../infrastructure/process/service.js";
import { costReport } from "../cost-command.js";
import { readSavedHealth } from "../health/health-report.js";

// The local API's routes (T-344, 3d): every read route answers from the data the CLI already
// reads; the act routes need `act` scope, and /ask needs an explicit approval. Queue and
// actions read the decision ledger (T-345): what waits on the owner, and what ran on its own.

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

// Reads the ledger; no database yet means nothing has been decided yet.
async function readLedger<T>(
  read: (store: Awaited<ReturnType<typeof openSessionStoreReadOnly>>) => T,
  empty: T,
): Promise<T> {
  let store: Awaited<ReturnType<typeof openSessionStoreReadOnly>>;
  try {
    store = await openSessionStoreReadOnly();
  } catch {
    return empty;
  }
  try {
    return read(store);
  } finally {
    store.close();
  }
}

async function writeLedger<T>(
  write: (
    store: Awaited<ReturnType<typeof openSessionStore>>,
  ) => T | Promise<T>,
): Promise<T> {
  const store = await openSessionStore();
  try {
    return await write(store);
  } finally {
    store.close();
  }
}

async function resolve(
  actionId: string,
  resolution: "approved" | "rejected",
  caller: string,
) {
  // After an approval the engine checks whether this is the third in a row of its kind and, if
  // so, writes a rule proposal. A proposal never changes behaviour until the owner accepts it.
  const result = await writeLedger((store) => {
    const resolved = resolveQueued(
      store,
      actionId,
      resolution,
      `api:${caller}`,
    );
    return {
      ...resolved,
      proposed:
        resolved.ok && resolution === "approved"
          ? proposeRules(store).map((rule) => rule.id)
          : [],
    };
  });
  if (!result.ok)
    return bad(result.reason === "Already resolved" ? 409 : 404, result.reason);
  return ok({
    actionId,
    resolution,
    proposedRules: result.proposed,
    grant: result.grant
      ? { grantId: result.grant.grantId, expiresAt: result.grant.expiresAt }
      : null,
  });
}

function answer(id: string, answerTo: "accepted" | "dismissed") {
  const result = answerRule(id, answerTo);
  if (!result.ok)
    return bad(result.reason === "No such rule" ? 404 : 409, result.reason);
  return ok({ rule: result.rule });
}

async function undo(actionId: string, caller: string) {
  const result = await writeLedger((store) =>
    performUndo(store, actionId, `api:${caller}`),
  );
  if (!result.ok)
    return bad(result.status === "missing" ? 404 : 409, result.reason);
  return ok({
    actionId,
    undo: result.strategy,
    executed: true,
    restored: result.restored,
    removed: result.removed,
  });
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
    {
      method: "GET",
      path: "/queue",
      scope: "read",
      handler: async () =>
        ok({ items: await readLedger((store) => listQueue(store), []) }),
    },
    {
      method: "GET",
      path: "/runs",
      scope: "read",
      handler: async ({ query }) => {
        const state = query.get("state");
        const source = query.get("source");
        if (state && !RUN_STATES.includes(state as RunState))
          return bad(400, `state must be one of ${RUN_STATES.join(", ")}`);
        if (source && !RUN_SOURCES.includes(source as RunSource))
          return bad(400, `source must be one of ${RUN_SOURCES.join(", ")}`);
        const limit = intParam(query.get("limit"), 100, 1, 500);
        if (limit === null) return bad(400, "limit must be 1-500");
        const runs = await readLedger(
          (store) =>
            listRuns(store, {
              state: (state as RunState) ?? undefined,
              source: (source as RunSource) ?? undefined,
              profile: query.get("profile") ?? undefined,
              taskId: query.get("task") ?? undefined,
              parentRunId: query.get("parent") ?? undefined,
            }).slice(0, limit),
          [],
        );
        return ok({ runs, board: runBoard(runs) });
      },
    },
    {
      method: "GET",
      path: "/runs/:id",
      scope: "read",
      handler: async ({ params }) => {
        const run = await readLedger(
          (store) => currentRun(store, params.id),
          null,
        );
        return run ? ok(run) : bad(404, "No such run");
      },
    },
    {
      method: "GET",
      path: "/actions",
      scope: "read",
      handler: async () =>
        ok({ items: await readLedger((store) => listActions(store), []) }),
    },
    {
      method: "POST",
      path: "/queue/:id/approve",
      scope: "act",
      handler: ({ params, caller }) => resolve(params.id, "approved", caller),
    },
    {
      method: "POST",
      path: "/queue/:id/reject",
      scope: "act",
      handler: ({ params, caller }) => resolve(params.id, "rejected", caller),
    },
    {
      method: "GET",
      path: "/pause",
      scope: "read",
      handler: async () => ok(pauseState()),
    },
    {
      method: "POST",
      path: "/pause",
      scope: "act",
      handler: ({ body, caller }) => {
        const reason = (body as { reason?: unknown } | null)?.reason;
        const state = pause(
          `api:${caller}`,
          typeof reason === "string" ? reason : undefined,
        );
        options.events.publish({ type: "paused", data: state });
        return ok(state);
      },
    },
    {
      method: "POST",
      path: "/resume",
      scope: "act",
      handler: () => {
        const state = resume();
        options.events.publish({ type: "resumed", data: state });
        return ok(state);
      },
    },
    {
      method: "GET",
      path: "/caps",
      scope: "read",
      handler: async () => ok(await spendCapStatus()),
    },
    {
      method: "POST",
      path: "/caps/:profile/lift",
      scope: "act",
      handler: ({ params }) => {
        const state = liftProfile(params.profile);
        if (!state)
          return bad(404, "No spend-cap pause for that profile today");
        options.events.publish({ type: "cap-lifted", data: state });
        return ok(state);
      },
    },
    {
      method: "GET",
      path: "/rules",
      scope: "read",
      handler: async () => ok({ items: listRules() }),
    },
    {
      method: "POST",
      path: "/rules/:id/accept",
      scope: "act",
      handler: ({ params }) => answer(params.id, "accepted"),
    },
    {
      method: "POST",
      path: "/rules/:id/dismiss",
      scope: "act",
      handler: ({ params }) => answer(params.id, "dismissed"),
    },
    {
      method: "POST",
      path: "/actions/:id/undo",
      scope: "act",
      handler: ({ params, caller }) => undo(params.id, caller),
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
