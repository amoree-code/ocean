import type { Server } from "node:http";
import { oceanEnv, oceanRoot } from "@ocean/core/shared/paths.js";
import { createEventHub, type EventHub } from "@ocean/services/api/events.js";
import { createApiServer } from "@ocean/services/api/server.js";
import {
  diffSnapshots,
  type Snapshot,
  snapshotPath,
} from "@ocean/work/runs/workflow/watch.js";
import { loadWorkflows } from "@ocean/work/runs/workflow/workflow.js";
import {
  apiToken,
  clearApiDiscovery,
  readApiDiscovery,
  writeApiDiscovery,
} from "../../../infrastructure/api/token-store.js";
import { readSavedHealth } from "../health/health-report.js";
import { fireDue, fireTrigger } from "../workflows-runtime.js";
import { watchLedger } from "./ledger-events.js";
import { apiRoutes } from "./routes.js";

// `ocean service` starts the local API here (T-344, 3d): 127.0.0.1 only, the token from the
// keychain (or OCEAN_API_TOKEN), the port in bridge/state/api.json for clients to find.

const DEFAULT_PORT = 4747;
const HEALTH_POLL_MS = 30_000;
const FILE_POLL_MS = 15_000;
const INTERVAL_POLL_MS = 30_000;

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : port);
    });
  });
}

// The health check runs in its own process, so the service learns of a change by reading the
// saved report: one `health` event whenever the status or the counts differ from the last look.
function watchHealth(events: EventHub): NodeJS.Timeout {
  let last: string | undefined;
  const look = async () => {
    const saved = await readSavedHealth();
    if (!saved) return;
    const key = JSON.stringify([saved.report.status, saved.report.counts]);
    if (last !== undefined && key !== last)
      events.publish({
        type: "health",
        data: {
          status: saved.report.status,
          counts: saved.report.counts,
          generatedAt: saved.report.generatedAt,
        },
      });
    last = key;
  };
  void look();
  const timer = setInterval(look, HEALTH_POLL_MS);
  timer.unref();
  return timer;
}

// A workflow whose trigger is `file <path>` fires when something under that path appears,
// changes or goes. The first look only takes the baseline, so a restart fires nothing.
function watchFiles(): NodeJS.Timeout {
  const before = new Map<string, Snapshot>();
  const look = () => {
    const paths = new Set<string>();
    for (const entry of loadWorkflows())
      if (entry.workflow?.enabled && entry.workflow.trigger.kind === "file")
        paths.add(entry.workflow.trigger.name);
    for (const known of before.keys())
      if (!paths.has(known)) before.delete(known);
    for (const path of paths) {
      const after = snapshotPath(oceanRoot(), path);
      const last = before.get(path);
      before.set(path, after);
      if (!last) continue;
      const changed = diffSnapshots(last, after);
      if (!changed.length) continue;
      fireTrigger({
        kind: "file",
        names: [path],
        payload: { changed: changed.slice(0, 50) },
      }).done.catch((error) =>
        console.error(
          `file trigger failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }
  };
  look();
  const timer = setInterval(look, FILE_POLL_MS);
  timer.unref();
  return timer;
}

// A workflow whose trigger is `every <n><unit>` starts when its interval is up. A workflow that
// never ran starts one interval after the service came up, so a restart does not fire them all.
function watchIntervals(): NodeJS.Timeout {
  const armedAt = Date.now();
  const timer = setInterval(() => {
    fireDue(armedAt).catch((error) =>
      console.error(
        `interval trigger failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
  }, INTERVAL_POLL_MS);
  timer.unref();
  return timer;
}

// Returns a stop function, or null when another service already serves the API.
export async function startApiServer(): Promise<(() => Promise<void>) | null> {
  if (await readApiDiscovery()) return null;
  const events = createEventHub();
  const { token } = await apiToken();
  const server = createApiServer({
    tokens: token,
    events,
    routes: apiRoutes({ events, gatewayToken: oceanEnv("GATEWAY_TOKEN") }),
  });
  const wanted = Number(oceanEnv("API_PORT") ?? DEFAULT_PORT);
  const port = await listen(server, wanted).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    return listen(server, 0);
  });
  await writeApiDiscovery(port);
  const poll = watchHealth(events);
  const ledgerPoll = watchLedger(events);
  const filePoll = watchFiles();
  const intervalPoll = watchIntervals();
  console.log(`Ocean local API listening on 127.0.0.1:${port}`);
  return async () => {
    clearInterval(poll);
    clearInterval(ledgerPoll);
    clearInterval(filePoll);
    clearInterval(intervalPoll);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await clearApiDiscovery();
  };
}
