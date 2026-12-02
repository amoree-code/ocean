import { classifyIntent } from "@ocean/context/intent-router.js";
import { oceanRoot } from "@ocean/core/shared/paths.js";
import { knownTaskPrefixes } from "@ocean/core/shared/project-resolution.js";
import { markActionFailed } from "@ocean/work/runs/decision/ledger.js";
import { isPaused } from "@ocean/work/runs/decision/pause.js";
import { routeAction } from "@ocean/work/runs/decision/route.js";
import { loadAcceptedRules } from "@ocean/work/runs/decision/rules.js";
import { saveUndoSnapshot } from "@ocean/work/runs/decision/undo.js";
import {
  type OperationName,
  operationForIntent,
} from "@ocean/work/runs/operations/operation-contract.js";
import { runOperation } from "@ocean/work/runs/operations/record-operations.js";
import {
  type WriteCapture,
  withWriteCapture,
} from "@ocean/work/runs/operations/write-capture.js";
import {
  type ApprovalGrant,
  type GuardScope,
  guardedRunOperation,
} from "@ocean/work/runs/operations/write-guard.js";
import { openSessionStore } from "@ocean/work/sessions/session-store.js";
import { defaultBrainIndexPort } from "../../composition/runtime.js";

const OPERATION_BUDGET = {
  maxFiles: 20,
  maxBytes: 200_000,
  maxChars: 50_000,
  maxOperationCost: 10,
};

export async function runOperateCommand(text: string): Promise<void> {
  const classification = classifyIntent(text, await knownTaskPrefixes());
  const mapped = operationForIntent(classification);
  if (!mapped.operation) {
    console.log(
      JSON.stringify({
        classification,
        operation: null,
        ok: false,
        reason: mapped.reason,
      }),
    );
    return;
  }

  const operation = mapped.operation as OperationName;
  const scope: GuardScope = {
    action: operation,
    target: oceanRoot(),
    identifier: classification.identifier ?? null,
    projectId: null,
  };
  const sessionId = "cli-operate";

  // T-345: the decision engine sits in front of the guard. An action the owner is not needed
  // for gets its grant here and is logged with its undo; anything else waits in the queue and
  // is not run. An ambiguous or unknown intent skips routing: the guard refuses it by itself.
  let grant: ApprovalGrant | null = null;
  let autoActionId: string | null = null;
  if (classification.intent !== "unknown" && !classification.ambiguityReason) {
    const store = await openSessionStore();
    try {
      const routed = routeAction(
        store,
        sessionId,
        {
          profile: sessionId,
          op: operation,
          target: scope.target,
          identifier: scope.identifier,
          projectId: scope.projectId,
          confidence: classification.confidence,
        },
        { rules: loadAcceptedRules(), paused: isPaused(sessionId) },
      );
      if (routed.kind === "queued") {
        console.log(
          JSON.stringify({
            classification,
            operation,
            ok: false,
            queued: true,
            actionId: routed.decision.action.id,
            reasons: routed.decision.reasons,
            reason: `queued for approval (${routed.decision.reasons.join(", ")}); approve it, then run the same command again`,
          }),
        );
        process.exitCode = 2;
        return;
      }
      if (routed.kind !== "pass") grant = routed.grant;
      if (routed.kind === "auto") autoActionId = routed.decision.action.id;
    } finally {
      store.close();
    }
  }

  let captures: WriteCapture[] = [];
  const { decision, result } = await guardedRunOperation(
    {
      sessionId,
      classification,
      scope,
      budget: OPERATION_BUDGET,
      grant,
    },
    async (approval) => {
      const run = await withWriteCapture(() =>
        runOperation(operation, classification, OPERATION_BUDGET, {
          cwd: process.cwd(),
          query: text,
          approval: approval ?? undefined,
          indexPort: defaultBrainIndexPort,
          openStore: openSessionStore,
        }),
      );
      captures = run.captures;
      return run.value;
    },
  );

  const failed =
    !decision.allowed ||
    (result &&
      typeof result === "object" &&
      "ok" in result &&
      result.ok === false);
  // Keep what the write replaced so the owner can undo it later (24 h window).
  if (autoActionId && !failed) await saveUndoSnapshot(autoActionId, captures);
  if (autoActionId && failed) {
    const store = await openSessionStore();
    try {
      const reason =
        result && typeof result === "object" && "reason" in result
          ? String(result.reason)
          : decision.reason;
      markActionFailed(store, sessionId, autoActionId, reason);
    } finally {
      store.close();
    }
  }

  console.log(
    JSON.stringify({
      classification,
      operation,
      decision,
      ...(result ?? { ok: false, reason: decision.reason }),
    }),
  );
  if (
    !decision.allowed ||
    (result &&
      typeof result === "object" &&
      "ok" in result &&
      result.ok === false &&
      operation.endsWith(".write"))
  ) {
    process.exitCode = 2;
  }
}
