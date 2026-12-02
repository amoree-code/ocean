import assert from "node:assert/strict";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { classifyIntent } from "@ocean/context/intent-router.js";
import { oceanRoot } from "@ocean/core/shared/paths.js";
import {
  listActions,
  listQueue,
  markActionFailed,
  resolveQueued,
} from "@ocean/work/runs/decision/ledger.js";
import { routeAction } from "@ocean/work/runs/decision/route.js";
import { evaluateGuard } from "@ocean/work/runs/operations/write-guard.js";
import { invokeProviderHeadless } from "../dist/infrastructure/providers/provider-invocation.js";

// T-345 (Phase 4, slice 3): the call sites go through routeAction. Auto actions get a grant
// the guard accepts, queued ones do not run, and an approved grant is used exactly once.

const T0 = Date.parse("2026-12-02T10:00:00Z");
const SESSION = "route-session";
const BUDGET = {
  maxFiles: 10,
  maxBytes: 50_000,
  maxChars: 5_000,
  maxOperationCost: 5,
};

function fakeStore() {
  const events = [];
  const sessions = new Map();
  return {
    events,
    sessions,
    get: (id) => sessions.get(id) ?? null,
    create(input) {
      sessions.set(input.sessionId, input);
      return input;
    },
    appendEvent(sessionId, type, data) {
      assert.ok(sessions.has(sessionId), "events need a session row");
      const event = {
        eventId: events.length + 1,
        sessionId,
        type,
        data,
        createdAt: new Date(T0).toISOString(),
      };
      events.push(event);
      return event;
    },
    listEventsByType: (types) => events.filter((e) => types.includes(e.type)),
  };
}

const input = (over = {}) => ({
  profile: "helper",
  op: "task.update",
  target: path.join(oceanRoot(), "04-projects", "T-1.md"),
  identifier: "T-1",
  projectId: null,
  confidence: "high",
  now: T0,
  ...over,
});

const scopeOf = (i) => ({
  action: i.op,
  target: i.target,
  identifier: i.identifier,
  projectId: i.projectId,
});

test("a read passes straight through and never touches the ledger", () => {
  const store = fakeStore();
  assert.deepEqual(routeAction(store, SESSION, input({ op: "task.get" })), {
    kind: "pass",
  });
  assert.equal(store.events.length, 0);
});

test("auto: the engine issues a grant for this exact scope and logs the undo", () => {
  const store = fakeStore();
  const routed = routeAction(store, SESSION, input());
  assert.equal(routed.kind, "auto");
  assert.equal(routed.grant.sessionId, SESSION);
  assert.equal(store.sessions.get(SESSION).profile, "helper");
  assert.equal(listActions(store, T0)[0].undo.state, "available");
  const other = scopeOf(
    input({ target: path.join(oceanRoot(), "04-projects", "T-2.md") }),
  );
  const verdict = evaluateGuard({
    sessionId: SESSION,
    classification: classifyIntent("run the build"),
    scope: other,
    budget: BUDGET,
    grant: routed.grant,
    now: T0,
  });
  assert.equal(
    verdict.allowed,
    false,
    "the grant does not cover another target",
  );
});

test("queued: money, new recipient and paused are recorded and get no grant", () => {
  for (const extra of [{ money: true }, { newRecipient: true }]) {
    const store = fakeStore();
    const routed = routeAction(store, SESSION, input(extra));
    assert.equal(routed.kind, "queued");
    assert.equal(listQueue(store).length, 1);
    assert.equal(listActions(store, T0).length, 0);
  }
  const paused = routeAction(fakeStore(), SESSION, input(), { paused: true });
  assert.equal(paused.kind, "queued");
  assert.deepEqual(paused.decision.reasons, ["paused"]);
});

test("resume: an approved queue item yields its grant once, for the same scope only", () => {
  const store = fakeStore();
  const first = routeAction(store, SESSION, input({ money: true }));
  assert.equal(first.kind, "queued");
  // Not approved yet: asking again just queues again.
  assert.equal(
    routeAction(store, SESSION, input({ money: true })).kind,
    "queued",
  );
  const [item] = listQueue(store);
  const approval = resolveQueued(store, item.actionId, "approved", "owner", {
    now: T0,
  });
  assert.ok(approval.ok && approval.grant);

  assert.equal(
    routeAction(
      store,
      SESSION,
      input({ target: path.join(oceanRoot(), "04-projects", "T-9.md") }),
    ).kind,
    "auto",
  );
  assert.equal(
    routeAction(fakeStoreWith(store), "other-session", input({ money: true }))
      .kind,
    "queued",
    "approval is bound to its session",
  );

  const resumed = routeAction(store, SESSION, input({ money: true }));
  assert.equal(resumed.kind, "resumed");
  assert.equal(resumed.grant.grantId, approval.grant.grantId);
  const verdict = evaluateGuard({
    sessionId: SESSION,
    classification: classifyIntent("run the build"),
    scope: scopeOf(input()),
    budget: BUDGET,
    grant: resumed.grant,
    now: T0,
  });
  assert.equal(verdict.allowed, true, verdict.reason);

  // Single use: the same approval cannot run the action a second time.
  assert.equal(
    routeAction(store, SESSION, input({ money: true })).kind,
    "queued",
  );
});

test("resume: a rejected action and an expired grant never resume", () => {
  const store = fakeStore();
  routeAction(store, SESSION, input({ money: true }));
  const [item] = listQueue(store);
  resolveQueued(store, item.actionId, "rejected", "owner", { now: T0 });
  assert.equal(
    routeAction(store, SESSION, input({ money: true })).kind,
    "queued",
  );

  const late = fakeStore();
  routeAction(late, SESSION, input({ money: true }));
  const [waiting] = listQueue(late);
  resolveQueued(late, waiting.actionId, "approved", "owner", {
    now: T0,
    grantTtlMs: 1000,
  });
  const after = routeAction(
    late,
    SESSION,
    input({ money: true, now: T0 + 5000 }),
  );
  assert.equal(after.kind, "queued");
});

function fakeStoreWith(source) {
  return source;
}

async function fakeProvider(script) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ocean-route-fake-"));
  const file = path.join(dir, "fake-provider");
  await writeFile(file, script);
  await chmod(file, 0o755);
  return file;
}

const providerGuard = (classification) => ({
  sessionId: SESSION,
  classification,
  scope: {
    action: "provider.invoke",
    target: "claude",
    identifier: null,
    projectId: "ocean",
  },
  budget: BUDGET,
  grant: null,
});

const unixOnly = process.platform === "win32" ? test.skip : test;

unixOnly(
  "provider: without a grant the engine auto-approves a high-confidence call and logs it",
  async () => {
    const executable = await fakeProvider(
      '#!/bin/sh\necho \'{"result":"ok"}\'\nexit 0\n',
    );
    const store = fakeStore();
    const result = await invokeProviderHeadless({
      provider: "claude",
      prompt: "x",
      oceanSessionId: SESSION,
      cwd: os.tmpdir(),
      guard: providerGuard(classifyIntent("run the build")),
      executable,
      ledger: { store, profile: "helper" },
    });
    assert.equal(result.status, "completed", result.reason);
    const [action] = listActions(store, Date.now());
    assert.equal(action.action.op, "provider.invoke");
    assert.equal(action.undo.state, "none");
  },
);

test("provider: a medium-confidence call is queued and never spawned", async () => {
  const executable = await fakeProvider(
    "#!/bin/sh\necho SHOULD-NOT-RUN\nexit 0\n",
  );
  const store = fakeStore();
  const result = await invokeProviderHeadless({
    provider: "claude",
    prompt: "x",
    oceanSessionId: SESSION,
    cwd: os.tmpdir(),
    guard: providerGuard({
      ...classifyIntent("run the build"),
      confidence: "medium",
    }),
    executable,
    ledger: { store, profile: "helper" },
  });
  assert.equal(result.status, "denied");
  assert.match(result.reason, /queued for approval \(low-confidence\)/);
  assert.equal(result.output, "");
  assert.equal(listQueue(store).length, 1);
});

test("provider: without a ledger the guard behaves as before and denies", async () => {
  const result = await invokeProviderHeadless({
    provider: "claude",
    prompt: "x",
    oceanSessionId: SESSION,
    cwd: os.tmpdir(),
    guard: providerGuard(classifyIntent("run the build")),
  });
  assert.equal(result.status, "denied");
  assert.equal(result.guard.code, "no-consent");
});

test("a failed auto action keeps its log line but has nothing to undo", () => {
  const store = fakeStore();
  const routed = routeAction(store, SESSION, input());
  const id = routed.decision.action.id;
  markActionFailed(
    store,
    SESSION,
    id,
    "write refused: record slug is missing",
    T0,
  );
  const [item] = listActions(store, T0);
  assert.equal(item.failed, true);
  assert.equal(item.undo.state, "none");
});
