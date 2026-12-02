import type { SessionStorePort } from "@ocean/core/domain/ports/session-store-port.js";
import {
  type ApprovalGrant,
  computeScopeHash,
  createGrant,
  type GuardScope,
} from "../operations/write-guard.js";
import type { ActionRecord, Decision, QueueReason } from "./decision.js";

// T-345 (Phase 4): the decision ledger. The queue and the action log are not tables: they are
// four event types in `session_events` (no migration), read back by type. A queued action is
// "pending" until a `decision_resolved` event names it; an approval carries the ApprovalGrant
// the write guard needs, so approving is what finally produces a grant.

const AUTO = "decision_auto";
const QUEUED = "decision_queued";
const RESOLVED = "decision_resolved";
const UNDONE = "decision_undone";
const GRANT_USED = "decision_grant_used";
const FAILED = "decision_failed";

export type LedgerStore = Pick<
  SessionStorePort,
  "appendEvent" | "listEventsByType"
>;

export type QueueItem = {
  actionId: string;
  sessionId: string;
  action: ActionRecord;
  reasons: QueueReason[];
  queuedAt: string;
};

type UndoState = "available" | "expired" | "undone" | "none";

export type ActionItem = {
  actionId: string;
  sessionId: string;
  action: ActionRecord;
  // The learned rule that let this action run on its own, if any.
  rule: string | null;
  at: string;
  failed: boolean;
  undo: {
    strategy: string | null;
    expiresAt: string | null;
    state: UndoState;
  };
};

type Resolution = "approved" | "rejected";

type Resolved = {
  actionId: string;
  resolution: Resolution;
  by: string;
  at: string;
  grant: ApprovalGrant | null;
};

function parse<T>(data: string): T | null {
  try {
    return JSON.parse(data) as T;
  } catch {
    return null;
  }
}

// Writes the outcome of decide(): auto actions go to the action log, the rest to the queue.
export function recordDecision(
  store: LedgerStore,
  sessionId: string,
  decision: Decision,
) {
  const queued = decision.route === "queue";
  return store.appendEvent(
    sessionId,
    queued ? QUEUED : AUTO,
    JSON.stringify({
      action: decision.action,
      reasons: decision.reasons,
      rule: decision.rule,
    }),
  );
}

function resolutions(store: LedgerStore): Map<string, Resolved> {
  const map = new Map<string, Resolved>();
  for (const event of store.listEventsByType([RESOLVED])) {
    const data = parse<Resolved>(event.data);
    if (data?.actionId) map.set(data.actionId, data);
  }
  return map;
}

function queuedEvents(store: LedgerStore): QueueItem[] {
  const items: QueueItem[] = [];
  for (const event of store.listEventsByType([QUEUED])) {
    const data = parse<{ action: ActionRecord; reasons: QueueReason[] }>(
      event.data,
    );
    if (!data?.action?.id) continue;
    items.push({
      actionId: data.action.id,
      sessionId: event.sessionId,
      action: data.action,
      reasons: data.reasons ?? [],
      queuedAt: event.createdAt,
    });
  }
  return items;
}

// Every queued action the owner has answered, oldest answer first. Rule learning reads this.
export type AnsweredItem = {
  action: ActionRecord;
  reasons: QueueReason[];
  resolution: Resolution;
  at: string;
};

export function answeredQueue(store: LedgerStore): AnsweredItem[] {
  const queued = new Map(
    queuedEvents(store).map((item) => [item.actionId, item]),
  );
  const answered: AnsweredItem[] = [];
  for (const [actionId, resolved] of resolutions(store)) {
    const item = queued.get(actionId);
    if (!item) continue;
    answered.push({
      action: item.action,
      reasons: item.reasons,
      resolution: resolved.resolution,
      at: resolved.at,
    });
  }
  return answered;
}

// What waits on the owner: queued and not yet approved or rejected. Oldest first.
export function listQueue(store: LedgerStore): QueueItem[] {
  const done = resolutions(store);
  return queuedEvents(store).filter((item) => !done.has(item.actionId));
}

// Approves or rejects one queued action. An approval returns the grant the write guard
// accepts for exactly this action, target and scope; a rejection returns none. A second
// resolution of the same action is refused, so an approval cannot be flipped or replayed.
export function resolveQueued(
  store: LedgerStore,
  actionId: string,
  resolution: Resolution,
  by: string,
  options: { now?: number; grantTtlMs?: number } = {},
): { ok: true; grant: ApprovalGrant | null } | { ok: false; reason: string } {
  const item = queuedEvents(store).find((entry) => entry.actionId === actionId);
  if (!item) return { ok: false, reason: "No such queued action" };
  if (resolutions(store).has(actionId))
    return { ok: false, reason: "Already resolved" };
  const now = options.now ?? Date.now();
  const grant =
    resolution === "approved"
      ? createGrant(
          item.sessionId,
          {
            action: item.action.op,
            target: item.action.target,
            identifier: item.action.identifier,
            projectId: item.action.projectId,
          },
          { now, ttlMs: options.grantTtlMs },
        )
      : null;
  const record: Resolved = {
    actionId,
    resolution,
    by,
    at: new Date(now).toISOString(),
    grant,
  };
  store.appendEvent(item.sessionId, RESOLVED, JSON.stringify(record));
  return { ok: true, grant };
}

// The approved grant for a queued action, for the run that resumes it.
export function approvedGrant(
  store: LedgerStore,
  actionId: string,
): ApprovalGrant | null {
  const found = resolutions(store).get(actionId);
  return found?.resolution === "approved" ? found.grant : null;
}

// The unused, unexpired approved grant for this session and exact scope, for the run that
// resumes a queued action. Matching is by scope hash, so an approval for one target never
// covers another.
export function findApprovedGrant(
  store: LedgerStore,
  sessionId: string,
  scope: GuardScope,
  now = Date.now(),
): ApprovalGrant | null {
  const hash = computeScopeHash(scope);
  const used = new Set<string>();
  for (const event of store.listEventsByType([GRANT_USED])) {
    const data = parse<{ grantId?: string }>(event.data);
    if (data?.grantId) used.add(data.grantId);
  }
  for (const entry of resolutions(store).values()) {
    const grant = entry.grant;
    if (entry.resolution !== "approved" || !grant) continue;
    if (grant.sessionId !== sessionId || grant.scopeHash !== hash) continue;
    if (used.has(grant.grantId) || Date.parse(grant.expiresAt) <= now) continue;
    return grant;
  }
  return null;
}

// Grants are single-use: recording the use is what stops an approved action being replayed.
export function markGrantUsed(
  store: LedgerStore,
  sessionId: string,
  grant: ApprovalGrant,
  now = Date.now(),
) {
  store.appendEvent(
    sessionId,
    GRANT_USED,
    JSON.stringify({ grantId: grant.grantId, at: new Date(now).toISOString() }),
  );
}

// An auto action whose run failed or was refused changed nothing, so it has nothing to undo.
export function markActionFailed(
  store: LedgerStore,
  sessionId: string,
  actionId: string,
  reason: string,
  now = Date.now(),
) {
  store.appendEvent(
    sessionId,
    FAILED,
    JSON.stringify({
      actionId,
      reason: reason.slice(0, 300),
      at: new Date(now).toISOString(),
    }),
  );
}

// Auto actions, newest first, each with the state of its 24 h undo.
export function listActions(
  store: LedgerStore,
  now = Date.now(),
  limit = 100,
): ActionItem[] {
  const undone = new Set<string>();
  for (const event of store.listEventsByType([UNDONE])) {
    const data = parse<{ actionId?: string }>(event.data);
    if (data?.actionId) undone.add(data.actionId);
  }
  const failed = new Set<string>();
  for (const event of store.listEventsByType([FAILED])) {
    const data = parse<{ actionId?: string }>(event.data);
    if (data?.actionId) failed.add(data.actionId);
  }
  const items: ActionItem[] = [];
  for (const event of store.listEventsByType([AUTO])) {
    const data = parse<{ action: ActionRecord; rule?: string | null }>(
      event.data,
    );
    const action = data?.action;
    if (!action?.id) continue;
    const plan = action.undo;
    const state: UndoState =
      !plan || failed.has(action.id)
        ? "none"
        : undone.has(action.id)
          ? "undone"
          : Date.parse(plan.expiresAt) <= now
            ? "expired"
            : "available";
    items.push({
      actionId: action.id,
      sessionId: event.sessionId,
      action,
      rule: data?.rule ?? null,
      at: event.createdAt,
      failed: failed.has(action.id),
      undo: {
        strategy: plan?.strategy ?? null,
        expiresAt: plan?.expiresAt ?? null,
        state,
      },
    });
  }
  return items.reverse().slice(0, limit);
}

// What can still be undone: the action, its plan and its session, or why not.
export function findUndoable(
  store: LedgerStore,
  actionId: string,
  now = Date.now(),
):
  | {
      ok: true;
      plan: NonNullable<ActionRecord["undo"]>;
      action: ActionRecord;
      sessionId: string;
    }
  | { ok: false; reason: string } {
  const item = listActions(store, now, Number.MAX_SAFE_INTEGER).find(
    (entry) => entry.actionId === actionId,
  );
  if (!item) return { ok: false, reason: "No such action" };
  if (item.undo.state === "none")
    return { ok: false, reason: "This action has nothing to undo" };
  if (item.undo.state === "undone")
    return { ok: false, reason: "Already undone" };
  if (item.undo.state === "expired")
    return { ok: false, reason: "The 24 h undo window has passed" };
  return {
    ok: true,
    plan: item.action.undo as NonNullable<ActionRecord["undo"]>,
    action: item.action,
    sessionId: item.sessionId,
  };
}

// Marks an auto action undone, once, inside its window. Returns the plan so the caller can
// carry it out; the ledger only records that the owner asked.
export function undoAction(
  store: LedgerStore,
  actionId: string,
  by: string,
  now = Date.now(),
):
  | { ok: true; plan: NonNullable<ActionRecord["undo"]>; action: ActionRecord }
  | { ok: false; reason: string } {
  const found = findUndoable(store, actionId, now);
  if (!found.ok) return found;
  store.appendEvent(
    found.sessionId,
    UNDONE,
    JSON.stringify({ actionId, by, at: new Date(now).toISOString() }),
  );
  return { ok: true, plan: found.plan, action: found.action };
}
