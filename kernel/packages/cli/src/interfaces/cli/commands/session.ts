import { readFile } from "node:fs/promises";
import path from "node:path";
import { promoteSessionToKnowledge } from "@ocean/brain/sessions-capture/session-promotion.js";
import { oceanPath, oceanRoot, SYSTEM_DIR } from "@ocean/core/shared/paths.js";
import { resumeAgent } from "@ocean/work/runs/run-agent.js";
import { reconcileStaleRuns } from "@ocean/work/runs/run-ledger.js";
import {
  applyRetention,
  DEFAULT_KEEP_DAYS,
  planRetention,
  simulateRetention,
} from "@ocean/work/sessions/session-retention.js";
import { openSessionStore } from "@ocean/work/sessions/session-store.js";
import {
  defaultAgentRuntime,
  defaultSessionStoreFactory,
  defaultSessionStoreOpener,
} from "../../../composition/runtime.js";

export async function commandSession(): Promise<void> {
  const action = process.argv[3] ?? "list";
  const store = await openSessionStore();
  if (action === "list") {
    console.log(JSON.stringify(store.list()));
    store.close();
  } else if (action === "show") {
    const sessionId = process.argv[4] ?? "";
    const session = store.get(sessionId);
    const entryEvent = session
      ? store
          .listEvents(sessionId)
          .find((event) => event.type === "session_entry_contract")
      : undefined;
    store.close();
    if (!session) {
      console.error("Session not found");
      process.exitCode = 1;
    } else
      console.log(
        JSON.stringify({
          ...session,
          entryContract: entryEvent ? JSON.parse(entryEvent.data) : null,
        }),
      );
  } else if (action === "summary") {
    const sessionId = process.argv[4] ?? "";
    const session = store.get(sessionId);
    store.close();
    if (!session) {
      console.error("Session not found");
      process.exitCode = 1;
    } else if (!session.summaryPath) {
      console.error("Session summary not available");
      process.exitCode = 1;
    } else {
      try {
        console.log(
          await readFile(
            path.resolve(oceanRoot(), session.summaryPath),
            "utf8",
          ),
        );
      } catch {
        console.error("Session summary file is missing");
        process.exitCode = 1;
      }
    }
  } else if (action === "events") {
    const sessionId = process.argv[4] ?? "";
    const session = store.get(sessionId);
    const events = session ? store.listEvents(sessionId) : [];
    store.close();
    if (!session) {
      console.error("Session not found");
      process.exitCode = 1;
    } else console.log(JSON.stringify(events, null, 2));
  } else if (action === "resume") {
    const sessionId = process.argv[4];
    const prompt = process.argv.slice(5).join(" ");
    store.close();
    if (!sessionId || !prompt) {
      console.error("Usage: ocean session resume <session-id> <prompt>");
      process.exitCode = 1;
    } else {
      const session = await resumeAgent(sessionId, prompt, defaultAgentRuntime);
      console.log(
        JSON.stringify({
          sessionId: session.sessionId,
          status: session.status,
        }),
      );
    }
  } else if (action === "promote") {
    const sessionId = process.argv[4];
    const target = process.argv[5] ?? "knowledge/lessons";
    store.close();
    if (!sessionId) {
      console.error(
        "Usage: ocean session promote <session-id> [knowledge/<kind>] --approve",
      );
      process.exitCode = 1;
    } else {
      try {
        console.log(
          JSON.stringify(
            await promoteSessionToKnowledge(
              sessionId,
              defaultSessionStoreFactory,
              target,
              process.argv.includes("--approve"),
            ),
            null,
            2,
          ),
        );
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    }
  } else if (action === "doctor") {
    const thresholdHours = Number(process.argv[4] ?? "24");
    const apply = process.argv.includes("--apply");
    if (!Number.isFinite(thresholdHours) || thresholdHours <= 0) {
      store.close();
      console.error("Usage: ocean session doctor [hours] [--apply]");
      process.exitCode = 1;
    } else {
      const thresholdMs = thresholdHours * 60 * 60 * 1000;
      // Runs are read before the sessions are closed: a session still working (not stale)
      // keeps its run, a dead one loses it.
      const staleIds = new Set(
        store.listStaleRunning(thresholdMs).map((session) => session.sessionId),
      );
      const staleRuns = reconcileStaleRuns(store, thresholdMs, {
        apply,
        isLive: (run) => {
          const session = store.get(run.sessionId);
          return session?.status === "running" && !staleIds.has(run.sessionId);
        },
      });
      const stale = apply
        ? store.reconcileStaleRunning(thresholdMs)
        : store.listStaleRunning(thresholdMs);
      console.log(
        JSON.stringify({
          apply,
          thresholdHours,
          staleRuns: staleRuns.map((run) => ({
            runId: run.runId,
            source: run.source,
            updatedAt: run.updatedAt,
          })),
          stale: stale.map((session) => ({
            sessionId: session.sessionId,
            provider: session.provider,
            updatedAt: session.updatedAt,
          })),
          integrity: store.integrityCheck(),
        }),
      );
      store.close();
    }
  } else if (action === "compact") {
    const keepDaysIndex = process.argv.indexOf("--keep-days");
    const keepDays =
      keepDaysIndex >= 0
        ? Number(process.argv[keepDaysIndex + 1])
        : DEFAULT_KEEP_DAYS;
    const simulate = process.argv.includes("--simulate");
    const apply = process.argv.includes("--apply");
    const beforeIndex = process.argv.indexOf("--before");
    const before = beforeIndex >= 0 ? process.argv[beforeIndex + 1] : undefined;
    const planIndex = process.argv.indexOf("--plan");
    const fingerprint =
      planIndex >= 0 ? process.argv[planIndex + 1] : undefined;
    if (!Number.isFinite(keepDays) || keepDays <= 0) {
      store.close();
      console.error(
        "Usage: ocean session compact [--keep-days N] [--simulate|--apply --before <iso> --plan <fingerprint>] [--json]",
      );
      process.exitCode = 1;
      return;
    }
    const plan = planRetention(store, { keepDays, before });
    if (apply) {
      if (!before || !fingerprint) {
        store.close();
        console.error(
          "ocean session compact --apply requires --before <iso> and --plan <fingerprint> from a prior plan/--simulate run",
        );
        process.exitCode = 1;
        return;
      }
      try {
        const result = await applyRetention(
          store,
          oceanPath(SYSTEM_DIR, "sessions", "sessions.sqlite"),
          plan,
          fingerprint,
        );
        console.log(JSON.stringify({ apply: true, plan, result }, null, 2));
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      } finally {
        store.close();
      }
      return;
    }
    if (simulate) {
      const result = await simulateRetention(
        store,
        oceanPath(SYSTEM_DIR, "sessions", "sessions.sqlite"),
        plan,
        defaultSessionStoreOpener,
      );
      store.close();
      console.log(JSON.stringify({ simulate: true, plan, result }, null, 2));
      return;
    }
    store.close();
    console.log(JSON.stringify({ dryRun: true, plan }, null, 2));
  } else {
    store.close();
    console.error(
      "Usage: ocean session list|show <session-id>|summary <session-id>|events <session-id>|resume <session-id> <prompt>|promote <session-id> [knowledge/<kind>] --approve|doctor [hours] [--apply]|compact [--keep-days N] [--simulate]|compact --apply --before <iso> --plan <fingerprint>",
    );
    process.exitCode = 1;
  }
}
