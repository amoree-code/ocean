import { randomUUID } from "node:crypto";
import path from "node:path";
import { installedVoices } from "@ocean/connect/adopt/voices.js";
import type { RuntimeEvent } from "@ocean/core/domain/process-events.js";
import {
  profileCatalog,
  sessionProfile,
} from "@ocean/core/profiles/session-profile.js";
import {
  oceanPath,
  oceanRoot,
  WORKSPACE_PROJECT_ID,
} from "@ocean/core/shared/paths.js";
import type { EventHub } from "@ocean/services/api/events.js";
import type { ApiRoute } from "@ocean/services/api/server.js";
import {
  listActions,
  listQueue,
  resolveQueued,
} from "@ocean/work/runs/decision/ledger.js";
import {
  isPaused,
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
import { cancelRun, retryBlock } from "@ocean/work/runs/workflow/execute.js";
import { composioEvent } from "@ocean/work/runs/workflow/trigger.js";
import { loadWorkflow } from "@ocean/work/runs/workflow/workflow.js";
import {
  openSessionStore,
  openSessionStoreReadOnly,
} from "@ocean/work/sessions/session-store.js";
import { listTasksForFolder } from "@ocean/work/tasks/list-tasks.js";
import {
  newTask,
  previewTask,
  validTaskTitle,
} from "@ocean/work/tasks/new-task.js";
import { workspaceOverview } from "@ocean/work/tasks/overview.js";
import type { ClientEnv } from "../../../application/clients/clients.js";
import {
  createGatewayHandler,
  unscopedGatewayToken,
} from "../../../application/gateway/webhook-gateway.js";
import { listSchedules } from "../../../application/scheduler/local-scheduler.js";
import {
  GROUPS,
  type GroupBy,
} from "../../../application/spend/claude-spend.js";
import { spendCapStatus } from "../../../application/spend/spend-caps.js";
import { memoryLookup } from "../../../application/talk/memory-lookup.js";
import {
  readWorkDigest,
  type WorkDigest,
} from "../../../application/talk/work-digest.js";
import {
  defaultAgentRuntime,
  defaultBrainIndexPort,
} from "../../../composition/runtime.js";
import { serviceStatus } from "../../../infrastructure/process/service.js";
import { lazyOllamaEmbedder } from "../../../infrastructure/providers/ollama-embedder.js";
import { finalText } from "../../../infrastructure/providers/session-facts-completer.js";
import {
  TALK_HISTORY_MAX,
  TALK_TEXT_MAX,
  type Talk,
  type TalkTurn,
  talkCompleter,
} from "../../../infrastructure/providers/talk-completer.js";
import {
  describeTalkProviders,
  isTalkProvider,
  providerAvailable,
  validModel,
  writeTalkChoice,
} from "../../../infrastructure/providers/talk-provider.js";
import {
  readSharedSettings,
  refuseChange,
  SHARED_SETTINGS,
  type SharedChange,
  writeSharedSettings,
} from "../../../infrastructure/settings/shared-settings.js";
import { costReport } from "../cost-command.js";
import { readSavedHealth } from "../health/health-report.js";
import { fireTrigger, retryInBackground } from "../workflows-runtime.js";
import { aiToolsRoutes } from "./ai-tools-routes.js";
import { dailyLifeRoutes } from "./daily-life-routes.js";
import { meetingRoutes } from "./meeting-routes.js";
import { vaultRoutes } from "./vault-routes.js";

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
const ASK_ANSWER_MAX = 4000;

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
  const events: RuntimeEvent[] = [];
  const session = await runAgent(
    {
      sessionId,
      onEvent: (event) => events.push(event),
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
  // The agent's last words, for a caller that says them (the companion's voice approval).
  const answer = finalText(events)?.trim().slice(0, ASK_ANSWER_MAX) || null;
  return ok({
    sessionId: session.sessionId,
    status: session.status,
    profile,
    answer,
  });
}

// One spoken turn with the companion (T-347 S7v talk). A bare model call with no tools: it
// cannot change anything, so unlike /ask it needs no approval. An instruction to act comes back
// as `action` for the caller to send through /ask. Pause stops it like any model call. Each turn
// carries a read-only digest of his work, so questions about it need no agent run; for the rest of
// his world the model may ask for one search of his memory, which Ocean runs (memory-lookup.ts).
// With `stream: true` the answer comes as NDJSON (T-347 S7v D part 2): a `sentence` line for each
// sentence of `say` as the model writes it, then one `reply` (the same fields as the JSON answer)
// or one `error` line. Bad input and pause still answer with a plain status first.
async function talk(body: unknown, run: Talk, digest: WorkDigest) {
  const input = (body ?? {}) as {
    text?: unknown;
    history?: unknown;
    stream?: unknown;
  };
  if (typeof input.text !== "string" || !input.text.trim())
    return bad(400, "text is required");
  if (input.text.length > TALK_TEXT_MAX) return bad(413, "Text too large");
  if (input.history !== undefined && !Array.isArray(input.history))
    return bad(400, "history must be a list");
  const history: TalkTurn[] = [];
  for (const turn of (input.history ?? []) as unknown[]) {
    const t = turn as { role?: unknown; text?: unknown };
    if (
      (t?.role !== "user" && t?.role !== "ocean") ||
      typeof t.text !== "string" ||
      t.text.length > TALK_TEXT_MAX
    )
      return bad(400, "history turns are { role: user|ocean, text }");
    history.push({ role: t.role, text: t.text });
  }
  if (isPaused()) return bad(423, "Ocean is paused");
  const turn = {
    text: input.text.trim(),
    history: history.slice(-TALK_HISTORY_MAX),
    digest: await digest(),
  };
  if (input.stream === true)
    return { status: 200, body: null, lines: talkLines(run, turn) };
  const reply = await run(turn);
  if (!reply.ok) return bad(502, "No answer", { reason: reply.reason });
  return ok({ say: reply.say, action: reply.action, risky: reply.risky });
}

// Create a task from the app's typed request (T-348 S4). Nothing is written until the caller
// repeats the request with `confirmed: true`: the first answer (428) says what would be created,
// the way /ask asks for approval, so a typed line alone never creates anything.
async function createTask(body: unknown) {
  const input = (body ?? {}) as {
    title?: unknown;
    project?: unknown;
    confirmed?: unknown;
  };
  const title = typeof input.title === "string" ? input.title : undefined;
  if (!validTaskTitle(title))
    return bad(400, "title is a single line of at most 200 characters");
  const project =
    typeof input.project === "string" && input.project.trim()
      ? input.project.trim()
      : WORKSPACE_PROJECT_ID;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(project))
    return bad(400, "project is not a valid project id");
  try {
    if (input.confirmed !== true) {
      const preview = await previewTask(project, title);
      return {
        status: 428,
        body: {
          error: "Confirm to create this task",
          project,
          title: title.trim(),
          nextId: preview.id,
        },
      };
    }
    const created = await newTask(project, title);
    return ok({
      id: created.id,
      project,
      title: title.trim(),
      file: path.relative(oceanPath(), created.file),
    });
  } catch (error) {
    return bad(
      404,
      error instanceof Error ? error.message : "Could not create the task",
    );
  }
}

// The settings the app and the Obsidian plugin share (T-348 S6). A face reads them with their
// revision and writes changes; the whole request is refused when any change is not allowed.
async function sharedSettingsReply() {
  return { ...(await readSharedSettings()), ids: Object.keys(SHARED_SETTINGS) };
}

async function changeSharedSettings(
  body: unknown,
  publish: (rev: number) => void,
) {
  const input = (body ?? {}) as {
    changes?: unknown;
    id?: unknown;
    value?: unknown;
  };
  const list: unknown[] = Array.isArray(input.changes)
    ? input.changes
    : input.id !== undefined
      ? [{ id: input.id, value: input.value }]
      : [];
  if (!list.length || list.length > 20)
    return bad(400, "send 1 to 20 changes: { changes: [{ id, value }] }");
  const changes: SharedChange[] = [];
  for (const entry of list) {
    const change = entry as { id?: unknown; value?: unknown };
    if (typeof change?.id !== "string" || change.value === undefined)
      return bad(400, "each change is { id, value } (value null resets)");
    const refusal = refuseChange({ id: change.id, value: change.value });
    if (refusal) return bad(400, refusal);
    changes.push({ id: change.id, value: change.value });
  }
  const before = (await readSharedSettings()).rev;
  const state = await writeSharedSettings(changes);
  if (state.rev !== before) publish(state.rev);
  return ok({ ...state, ids: Object.keys(SHARED_SETTINGS) });
}

// Choose which provider answers talk (T-348 S1). Only a provider that is usable now can be
// chosen, so a choice never leaves talk without an answer. The body never carries a key.
async function chooseTalkProvider(body: unknown) {
  const input = (body ?? {}) as { provider?: unknown; model?: unknown };
  if (!isTalkProvider(input.provider)) return bad(400, "Unknown talk provider");
  if (input.model !== undefined && !validModel(input.model))
    return bad(400, "model is not a valid model name");
  if (!providerAvailable(input.provider))
    return bad(409, "That provider is not available on this machine");
  await writeTalkChoice({
    provider: input.provider,
    ...(input.model ? { model: input.model } : {}),
  });
  return ok(await describeTalkProviders());
}

// A one-line turn on the chosen provider, to show the owner it answers.
async function testTalkProvider(run: Talk) {
  if (isPaused()) return bad(423, "Ocean is paused");
  const started = Date.now();
  const reply = await run({ text: "Reply with one short word.", history: [] });
  return ok({
    ok: reply.ok,
    ...(reply.ok ? {} : { reason: reply.reason }),
    ms: Date.now() - started,
  });
}

async function* talkLines(
  run: Talk,
  turn: Omit<Parameters<Talk>[0], "onSay">,
): AsyncGenerator<unknown> {
  const ready: unknown[] = [];
  let wake: (() => void) | null = null;
  let finished = false;
  const put = (line: unknown) => {
    ready.push(line);
    wake?.();
  };
  run({ ...turn, onSay: (text) => put({ type: "sentence", text }) })
    .then(
      (reply) =>
        reply.ok
          ? {
              type: "reply",
              say: reply.say,
              action: reply.action,
              risky: reply.risky,
            }
          : { type: "error", error: "No answer", reason: reply.reason },
      () => ({ type: "error", error: "No answer", reason: "error" }),
    )
    .then((last) => {
      finished = true;
      put(last);
    });
  for (;;) {
    const line = ready.shift();
    if (line !== undefined) {
      yield line;
      continue;
    }
    if (finished) return;
    await new Promise<void>((resolve) => {
      wake = resolve;
    });
    wake = null;
  }
}

const TRIGGER_NAME = /^[a-z0-9][a-z0-9._-]*$/;
const TRIGGERS_PER_MINUTE = 30;

// Starts the matching workflows in the background and answers at once: an agent step can take
// minutes. 202 with the ids that matched, 404 when none did.
function accepted(event: Parameters<typeof fireTrigger>[0]) {
  const { matched, done } = fireTrigger(event);
  done.catch((error) =>
    console.error(
      `workflow trigger failed: ${error instanceof Error ? error.message : String(error)}`,
    ),
  );
  return matched.length
    ? { status: 202, body: { matched } }
    : bad(404, "No enabled workflow listens for this trigger");
}

export function apiRoutes(options: {
  events: EventHub;
  gatewayToken?: string;
  talk?: Talk;
  workDigest?: WorkDigest;
  clientEnv?: () => ClientEnv;
}): ApiRoute[] {
  const talkWith =
    options.talk ??
    talkCompleter(undefined, {
      lookup: memoryLookup({
        indexPort: defaultBrainIndexPort,
        embedder: lazyOllamaEmbedder(),
      }),
    });
  const digestWith = options.workDigest ?? readWorkDigest;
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
      method: "POST",
      path: "/tasks",
      scope: "act",
      handler: ({ body }) => createTask(body),
    },
    {
      // Every project's tasks (no goal text), the project count and a year of note activity:
      // what the Home dashboard reads from the vault, for clients that have no vault.
      method: "GET",
      path: "/overview",
      scope: "read",
      handler: async () => ok(await workspaceOverview()),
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
      // What runs next on its own: every saved schedule, soonest first. The prompt text is not
      // exposed here (it can hold private instructions); only when, for whom and why it stopped.
      method: "GET",
      path: "/schedule",
      scope: "read",
      handler: async () => {
        const schedules = await listSchedules();
        const items = schedules
          .map((item) => ({
            id: item.id,
            profile: item.profile,
            enabled: item.enabled,
            intervalMs: item.intervalMs,
            nextRunAt: item.nextRunAt,
            ...(item.stoppedReason
              ? { stoppedReason: item.stoppedReason }
              : {}),
          }))
          .sort((a, b) => a.nextRunAt.localeCompare(b.nextRunAt));
        return ok({ items });
      },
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
      method: "POST",
      path: "/runs/:id/cancel",
      scope: "act",
      handler: async ({ params }) => {
        try {
          return ok(await writeLedger((store) => cancelRun(store, params.id)));
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          return bad(message.startsWith("No such") ? 404 : 409, message);
        }
      },
    },
    {
      // Only a failed or cancelled workflow run can be retried. Starts it again from the first
      // step in the background and answers 202; the new run shows in /runs with `retryOf`.
      method: "POST",
      path: "/runs/:id/retry",
      scope: "act",
      handler: async ({ params }) => {
        const run = await readLedger(
          (store) => currentRun(store, params.id),
          null,
        );
        if (!run) return bad(404, "No such run");
        if (run.source !== "workflow" || !run.workflowId)
          return bad(400, "Only a workflow run can be retried");
        const entry = loadWorkflow(run.workflowId);
        if (!entry?.workflow)
          return bad(404, "The workflow file is missing or has problems");
        const workflow = entry.workflow;
        const blocked = await readLedger(
          (store) => retryBlock(store, workflow, params.id),
          "No ledger",
        );
        if (blocked) return bad(409, blocked);
        retryInBackground(workflow, params.id);
        return { status: 202, body: { retrying: params.id } };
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
    {
      method: "POST",
      path: "/talk",
      scope: "act",
      handler: ({ body }) => talk(body, talkWith, digestWith),
    },
    {
      method: "GET",
      path: "/settings",
      scope: "read",
      handler: async () => ok(await sharedSettingsReply()),
    },
    {
      method: "POST",
      path: "/settings",
      scope: "act",
      handler: ({ body }) =>
        changeSharedSettings(body, (rev) =>
          options.events.publish({ type: "settings", data: { rev } }),
        ),
    },
    {
      method: "GET",
      path: "/voices",
      scope: "read",
      handler: async () => ok({ voices: await installedVoices() }),
    },
    {
      method: "GET",
      path: "/talk/providers",
      scope: "read",
      handler: async () => ok(await describeTalkProviders()),
    },
    {
      method: "POST",
      path: "/talk/provider",
      scope: "act",
      handler: ({ body }) => chooseTalkProvider(body),
    },
    {
      method: "POST",
      path: "/talk/provider/test",
      scope: "act",
      handler: () => testTalkProvider(talkWith),
    },
  ];
  routes.push(...aiToolsRoutes({ clientEnv: options.clientEnv }));
  routes.push(...dailyLifeRoutes());
  routes.push(...vaultRoutes(), ...meetingRoutes());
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
  routes.push({
    method: "POST",
    path: "/triggers/event/:name",
    scope: "act",
    handler: ({ params, body }) =>
      TRIGGER_NAME.test(params.name)
        ? accepted({ kind: "event", names: [params.name], payload: body })
        : bad(400, "Invalid trigger name"),
  });
  // Webhook and Composio triggers come from outside: the gateway token, unscoped only.
  if (options.gatewayToken) {
    const spec = options.gatewayToken;
    const hits: number[] = [];
    const outside = (token: string | undefined) => {
      if (!unscopedGatewayToken(spec, token))
        return { status: 401, body: "Unauthorized" };
      const now = Date.now();
      while (hits[0] !== undefined && hits[0] < now - 60_000) hits.shift();
      if (hits.length >= TRIGGERS_PER_MINUTE)
        return { status: 429, body: "Rate limit exceeded" };
      hits.push(now);
      return null;
    };
    routes.push(
      {
        method: "POST",
        path: "/triggers/webhook/:name",
        scope: "own",
        handler: ({ params, body, token }) =>
          outside(token) ??
          (TRIGGER_NAME.test(params.name)
            ? accepted({ kind: "webhook", names: [params.name], payload: body })
            : bad(400, "Invalid trigger name")),
      },
      {
        method: "POST",
        path: "/triggers/composio",
        scope: "own",
        handler: ({ body, token }) => {
          const denied = outside(token);
          if (denied) return denied;
          const event = composioEvent(body);
          return event ? accepted(event) : bad(400, "Not a Composio trigger");
        },
      },
    );
  }
  return routes;
}
