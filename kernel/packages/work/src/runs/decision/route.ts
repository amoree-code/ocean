import type { SessionStorePort } from "@ocean/core/domain/ports/session-store-port.js";
import {
  OPERATION_KIND,
  type OperationName,
} from "../operations/operation-contract.js";
import {
  type ApprovalGrant,
  createGrant,
  type GuardScope,
} from "../operations/write-guard.js";
import {
  type ActionInput,
  buildActionRecord,
  type DecideOptions,
  type Decision,
  decide,
} from "./decision.js";
import { findApprovedGrant, markGrantUsed, recordDecision } from "./ledger.js";

// T-345 slice 3: the one entry the guard call sites use. It sits in front of the write guard:
// the engine decides whether the owner is needed; the guard still checks the grant it is given.
//   auto    -> the engine issues the grant for this exact scope, logs the action with its undo
//   resumed -> a queued action the owner approved: its grant is used once, never twice
//   queued  -> recorded and NOT run; it waits for the owner
//   pass    -> reads change nothing and stay out of the ledger
export type RoutedAction =
  | { kind: "pass" }
  | { kind: "auto"; decision: Decision; grant: ApprovalGrant }
  | { kind: "resumed"; grant: ApprovalGrant }
  | { kind: "queued"; decision: Decision };

export type RouteStore = Pick<
  SessionStorePort,
  "appendEvent" | "listEventsByType" | "get" | "create"
>;

function isRead(op: ActionInput["op"]): boolean {
  return op in OPERATION_KIND && OPERATION_KIND[op as OperationName] === "read";
}

// The ledger's events belong to a session row (foreign key), so make sure one exists.
function ensureSession(
  store: RouteStore,
  sessionId: string,
  profile: string,
  cwd: string,
) {
  if (store.get(sessionId)) return;
  store.create({
    sessionId,
    provider: "ocean",
    providerSessionId: null,
    parentSessionId: null,
    profile,
    profileIdentity: "",
    workingDirectory: cwd,
    resumeData: null,
  });
}

export function routeAction(
  store: RouteStore,
  sessionId: string,
  input: ActionInput,
  options: DecideOptions & { cwd?: string } = {},
): RoutedAction {
  if (isRead(input.op)) return { kind: "pass" };
  const now = input.now ?? Date.now();
  const scope: GuardScope = {
    action: input.op,
    target: input.target,
    identifier: input.identifier ?? null,
    projectId: input.projectId ?? null,
  };
  ensureSession(store, sessionId, input.profile, options.cwd ?? input.target);

  // A pause outranks an approval already given: the grant is left unused (it lapses on its own
  // TTL) and the action is queued again with the reason "paused".
  const approved = options.paused
    ? null
    : findApprovedGrant(store, sessionId, scope, now);
  if (approved) {
    markGrantUsed(store, sessionId, approved, now);
    return { kind: "resumed", grant: approved };
  }

  const decision = decide(buildActionRecord({ ...input, now }), options);
  recordDecision(store, sessionId, decision);
  if (decision.route === "queue") return { kind: "queued", decision };
  return {
    kind: "auto",
    decision,
    grant: createGrant(sessionId, scope, { now }),
  };
}
