import { randomUUID } from "node:crypto";
import type { IntentConfidence } from "@ocean/context/intent-router.js";
import {
  OPERATION_KIND,
  type OperationName,
} from "../operations/operation-contract.js";

// T-345 (Phase 4): the decision engine. Develops write-guard, does not replace it. The guard
// answers "is this write allowed with this grant"; the engine answers "does this action need
// the owner at all". Four checks, all must pass for an action to run on its own:
//   reversible ∧ no money ∧ no new outside recipient ∧ confidence ≥ 0.8
// Anything else goes to the queue. Pure functions: no I/O, the caller records the outcome.

export const AUTO_CONFIDENCE_THRESHOLD = 0.8;
export const UNDO_WINDOW_MS = 24 * 60 * 60 * 1000;

type DecisionAction =
  | OperationName
  | "execute.command"
  | "provider.invoke"
  | "capability.install";

type UndoStrategy = "restore-previous" | "remove-created" | "revert-command";

type UndoPlan = {
  strategy: UndoStrategy;
  expiresAt: string;
};

export type ActionRecord = {
  id: string;
  profile: string;
  op: DecisionAction;
  target: string;
  // What the write guard's scope hash needs, so an approval can become a matching grant.
  identifier: string | null;
  projectId: string | null;
  reversible: boolean;
  money: boolean;
  newRecipient: boolean;
  confidence: number;
  undo: UndoPlan | null;
  createdAt: string;
};

export type QueueReason =
  | "irreversible"
  | "money"
  | "new-recipient"
  | "low-confidence"
  | "paused";

export type Decision = {
  route: "auto" | "queue";
  reasons: QueueReason[];
  action: ActionRecord;
  // The accepted learned rule that waived low confidence, when one did.
  rule: string | null;
};

type OperationTraits = { reversible: boolean; undo: UndoStrategy | null };

// An action is reversible only when the engine can really take it back. A task update restores
// the file it overwrote; a task, memory or knowledge create is removed (those never overwrite).
// Reads change nothing, so they are reversible with nothing to undo. Completing a task also
// archives its folder and creating or binding a project writes the registry: neither is one
// file, there is no undo for them yet, so they queue. A command is irreversible unless the
// caller proves otherwise. A provider call has no durable effect of its own — what it writes
// passes the guard on its own — and its spend is bounded by caps, so it is not "money".
const TRAITS: Record<DecisionAction, OperationTraits> = {
  "task.get": { reversible: true, undo: null },
  "task.list": { reversible: true, undo: null },
  "task.update": { reversible: true, undo: "restore-previous" },
  "task.complete": { reversible: false, undo: null },
  "task.create": { reversible: true, undo: "remove-created" },
  "memory.search": { reversible: true, undo: null },
  "memory.write": { reversible: true, undo: "remove-created" },
  "knowledge.search": { reversible: true, undo: null },
  "knowledge.write": { reversible: true, undo: "remove-created" },
  "project.detect": { reversible: true, undo: null },
  "project.create": { reversible: false, undo: null },
  "project.update": { reversible: false, undo: null },
  "execute.command": { reversible: false, undo: null },
  "provider.invoke": { reversible: true, undo: null },
  // Installing a capability from outside (an adopted repository) always waits for the owner: it
  // brings in code or instructions an agent will act on, so it is never "reversible" here even
  // though `ocean market uninstall` removes it.
  "capability.install": { reversible: false, undo: null },
};

// Only record writes and commands change state, so only they need an undo plan. Reads have
// nothing to undo and a provider call has no durable effect of its own.
function changesState(op: DecisionAction): boolean {
  if (op === "execute.command") return true;
  return (
    op in OPERATION_KIND && OPERATION_KIND[op as OperationName] === "write"
  );
}

const CONFIDENCE_SCORE: Record<IntentConfidence, number> = {
  high: 0.9,
  medium: 0.6,
  low: 0.3,
};

export function confidenceScore(confidence: IntentConfidence | number): number {
  if (typeof confidence === "number") {
    return Number.isFinite(confidence)
      ? Math.min(1, Math.max(0, confidence))
      : 0;
  }
  return CONFIDENCE_SCORE[confidence] ?? 0;
}

export type ActionInput = {
  profile: string;
  op: DecisionAction;
  target: string;
  identifier?: string | null;
  projectId?: string | null;
  confidence: IntentConfidence | number;
  // What the operation table cannot know about this one action.
  money?: boolean;
  newRecipient?: boolean;
  reversible?: boolean;
  now?: number;
  id?: string;
};

// Builds the record from the operation table plus what the caller knows about this action.
// A caller may only make an action *less* safe through the flags (money, newRecipient) or
// declare a command reversible; the table's irreversible verdict for an operation it knows
// cannot be overridden upward.
export function buildActionRecord(input: ActionInput): ActionRecord {
  const now = input.now ?? Date.now();
  const traits = TRAITS[input.op] ?? { reversible: false, undo: null };
  const reversible =
    input.op === "execute.command"
      ? (input.reversible ?? false)
      : traits.reversible;
  const strategy: UndoStrategy | null =
    input.op === "execute.command" && reversible
      ? "revert-command"
      : traits.undo;
  return {
    id: input.id ?? randomUUID(),
    profile: input.profile,
    op: input.op,
    target: input.target,
    identifier: input.identifier ?? null,
    projectId: input.projectId ?? null,
    reversible,
    money: input.money ?? false,
    newRecipient: input.newRecipient ?? false,
    confidence: confidenceScore(input.confidence),
    undo:
      changesState(input.op) && reversible && strategy
        ? {
            strategy,
            expiresAt: new Date(now + UNDO_WINDOW_MS).toISOString(),
          }
        : null,
    createdAt: new Date(now).toISOString(),
  };
}

export type DecideOptions = {
  // Kill switch: everything queues while paused.
  paused?: boolean;
  threshold?: number;
  // Accepted learned rules (rules.ts). A rule waives low confidence for its profile + op and
  // nothing else: the other three checks and the pause switch still apply.
  rules?: {
    id: string;
    profile: string;
    op: string;
    waives: "low-confidence";
  }[];
};

// The four checks. A reversible write without an undo plan is treated as irreversible:
// "every auto action has undo" is enforced here, not hoped for.
export function decide(
  action: ActionRecord,
  options: DecideOptions = {},
): Decision {
  const threshold = options.threshold ?? AUTO_CONFIDENCE_THRESHOLD;
  const reasons: QueueReason[] = [];
  if (options.paused) reasons.push("paused");
  if (!action.reversible || (changesState(action.op) && !action.undo))
    reasons.push("irreversible");
  if (action.money) reasons.push("money");
  if (action.newRecipient) reasons.push("new-recipient");
  let rule: string | null = null;
  if (action.confidence < threshold) {
    const waiver = options.rules?.find(
      (entry) =>
        entry.profile === action.profile &&
        entry.op === action.op &&
        entry.waives === "low-confidence",
    );
    if (waiver) rule = waiver.id;
    else reasons.push("low-confidence");
  }
  return { route: reasons.length ? "queue" : "auto", reasons, action, rule };
}
