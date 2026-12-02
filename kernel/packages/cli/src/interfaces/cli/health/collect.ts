import { brainIndexPort } from "@ocean/brain/brain-index.js";
import { brainSearch, ensureIndexBuilt } from "@ocean/brain/brain-service.js";
import { readAudit } from "@ocean/brain/memory/memory-audit.js";
import type { SessionEvent } from "@ocean/core/domain/sessions/session.js";
import {
  failureRecurrence,
  listFailures,
} from "@ocean/services/health/failures.js";
import {
  readDrift,
  readHygieneHistory,
} from "@ocean/services/health/hygiene.js";
import { appliedLessonIds } from "@ocean/services/health/lesson-effect.js";
import {
  readLessonFrontmatter,
  readSearchEval,
  readTaskFrontmatter,
  type ScorecardInput,
  sessionTokens,
} from "@ocean/services/health/scorecard.js";
import {
  analyzeSessions,
  isFailureEvent,
  signatureStats,
  type TelemetryFinding,
} from "@ocean/services/health/telemetry.js";
import { openSessionStoreReadOnly } from "@ocean/work/sessions/session-store.js";
import { clientFindings } from "../../../application/clients/clients.js";
import { CLIENT_ADAPTERS } from "../../../application/clients/registry.js";
import { listSchedules } from "../../../application/scheduler/local-scheduler.js";
import { createOllamaEmbedder } from "../../../infrastructure/providers/ollama-embedder.js";

// Every name a client can write under: its id, the MCP clientInfo names it sends, and Claude's
// web chat as `ocean pull` imports it.
const CLIENT_NAMES = new Set([
  ...CLIENT_ADAPTERS.flatMap((adapter) => [
    adapter.id,
    ...(adapter.mcpClients ?? []).map((client) => client.name),
  ]),
  "claude.ai",
]);

// One search the way the MCP server runs brain_search: with the local embedder when it answers.
async function probeSearch(): Promise<ScorecardInput["search"]> {
  const result = await brainSearch({
    query: "ocean",
    limit: 1,
    indexPort: brainIndexPort,
    embedder: await createOllamaEmbedder().catch(() => null),
  });
  return {
    built: true,
    mode: result.mode,
    stale: result.stale,
    vector: result.vector,
  };
}

const TELEMETRY_DAYS = 30;

// What every health reader needs from one pass over the session store: the scorecard's input and
// the recurring errors telemetry sees in the last 30 days.
export async function collectHealthData(): Promise<{
  scorecard: ScorecardInput;
  telemetry: TelemetryFinding[];
}> {
  // A workspace with no session yet has no database: it scores as zero sessions, not an error.
  const store = await openSessionStoreReadOnly().catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  });
  let sessions: ScorecardInput["sessions"];
  const providers = new Map<string, string>();
  const tokens = { sessions: 0, reporting: 0, total: 0 };
  const applied = new Set<string>();
  let failures: ScorecardInput["failures"];
  let telemetry: TelemetryFinding[] = [];
  try {
    const all = store?.list() ?? [];
    sessions = all;
    tokens.sessions = all.length;
    // Only failure events are kept: the store holds far more than the signatures need.
    const failed = new Map<string, SessionEvent[]>();
    for (const session of all) {
      providers.set(session.sessionId, session.provider);
      const listed = store?.listEvents(session.sessionId) ?? [];
      failed.set(
        session.sessionId,
        listed.filter((event) => isFailureEvent(event.type)),
      );
      for (const id of appliedLessonIds(listed)) applied.add(id);
      const used = sessionTokens(listed);
      if (used === null) continue;
      tokens.reporting += 1;
      tokens.total += used;
    }
    const eventsOf = (id: string) => failed.get(id) ?? [];
    failures = failureRecurrence(
      await listFailures(),
      signatureStats(all, eventsOf, ""),
    );
    telemetry = analyzeSessions(
      all,
      eventsOf,
      new Date(Date.now() - TELEMETRY_DAYS * 86_400_000).toISOString(),
    );
  } finally {
    store?.close();
  }
  const search: ScorecardInput["search"] = (await ensureIndexBuilt())
    ? await probeSearch()
    : { built: false };
  const scorecard: ScorecardInput = {
    clients: await clientFindings(),
    sessions,
    memoryAudit: await readAudit(),
    writers: {
      clients: CLIENT_NAMES,
      sessionProvider: (id) => providers.get(id) ?? null,
    },
    tasks: await readTaskFrontmatter(),
    search,
    searchEval: await readSearchEval(),
    schedules: await listSchedules(),
    lessons: await readLessonFrontmatter(),
    lessonsApplied: [...applied],
    failures,
    tokens,
    hygiene: (await readHygieneHistory()).at(-1) ?? null,
    drift: await readDrift().then((drift) =>
      drift
        ? {
            records: drift.records,
            unrecorded: drift.unrecorded.length,
            since: drift.since,
          }
        : null,
    ),
  };
  return { scorecard, telemetry };
}
