import assert from "node:assert/strict";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildActionRecord,
  decide,
} from "@ocean/work/runs/decision/decision.js";
import {
  listActions,
  recordDecision,
  resolveQueued,
} from "@ocean/work/runs/decision/ledger.js";
import {
  answerRule,
  listRules,
  loadAcceptedRules,
  proposeRules,
  RULE_THRESHOLD,
} from "@ocean/work/runs/decision/rules.js";

// T-345 (Phase 4, slice 4): learned rules. Three approvals in a row propose a rule file, the
// owner accepts once, and the rule waives low confidence for that shape — and nothing else.

const T0 = Date.parse("2026-12-02T10:00:00Z");

function fakeStore() {
  const events = [];
  return {
    appendEvent(sessionId, type, data) {
      const event = {
        eventId: events.length + 1,
        sessionId,
        type,
        data,
        createdAt: new Date(T0 + events.length).toISOString(),
      };
      events.push(event);
      return event;
    },
    listEventsByType: (types) =>
      events.filter((event) => types.includes(event.type)),
  };
}

let counter = 0;
const make = (over = {}) =>
  buildActionRecord({
    profile: "researcher",
    op: "task.update",
    target: "/tmp/ocean/T-1/task.md",
    identifier: "T-1",
    projectId: "ocean",
    confidence: "medium",
    id: `act-${String(++counter).padStart(4, "0")}`,
    now: T0,
    ...over,
  });

// Queue one action and answer it.
function answered(store, resolution, over = {}) {
  const decision = decide(make(over));
  recordDecision(store, "s1", decision);
  resolveQueued(store, decision.action.id, resolution, "test", { now: T0 });
  return decision;
}

const tempDir = () => mkdtempSync(path.join(tmpdir(), "ocean-rules-"));

test("three approvals in a row propose a rule file; two do not", () => {
  const dir = tempDir();
  try {
    const store = fakeStore();
    for (let i = 0; i < RULE_THRESHOLD - 1; i++) answered(store, "approved");
    assert.deepEqual(proposeRules(store, T0, dir), []);
    answered(store, "approved");
    const created = proposeRules(store, T0, dir);
    assert.equal(created.length, 1);
    assert.equal(created[0].id, "researcher-task-update");
    const file = path.join(dir, "researcher-task-update.md");
    assert.ok(existsSync(file));
    const text = readFileSync(file, "utf8");
    assert.match(text, /status: proposed/);
    assert.match(text, /waives: low-confidence/);
    // A proposal changes nothing until accepted.
    assert.deepEqual(loadAcceptedRules(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a rejection resets the streak", () => {
  const dir = tempDir();
  try {
    const store = fakeStore();
    answered(store, "approved");
    answered(store, "approved");
    answered(store, "rejected");
    answered(store, "approved");
    assert.deepEqual(proposeRules(store, T0, dir), []);
    answered(store, "approved");
    answered(store, "approved");
    assert.equal(proposeRules(store, T0, dir).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("streaks are per profile and op", () => {
  const dir = tempDir();
  try {
    const store = fakeStore();
    answered(store, "approved");
    answered(store, "approved", { profile: "other" });
    answered(store, "approved");
    answered(store, "approved", { profile: "other" });
    answered(store, "approved");
    assert.deepEqual(
      proposeRules(store, T0, dir).map((rule) => rule.id),
      ["researcher-task-update"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only low-confidence approvals count: irreversible, money and new-recipient never become rules", () => {
  const dir = tempDir();
  try {
    const store = fakeStore();
    for (let i = 0; i < 4; i++) {
      answered(store, "approved", { op: "task.complete" }); // irreversible + low confidence
      answered(store, "approved", { op: "provider.invoke", money: true });
      answered(store, "approved", { op: "memory.write", newRecipient: true });
    }
    assert.deepEqual(proposeRules(store, T0, dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("proposing is idempotent and a dismissed rule is not proposed again", () => {
  const dir = tempDir();
  try {
    const store = fakeStore();
    for (let i = 0; i < 3; i++) answered(store, "approved");
    assert.equal(proposeRules(store, T0, dir).length, 1);
    assert.deepEqual(proposeRules(store, T0, dir), []);
    assert.equal(
      answerRule("researcher-task-update", "dismissed", T0, dir).ok,
      true,
    );
    answered(store, "approved");
    assert.deepEqual(proposeRules(store, T0, dir), []);
    assert.equal(listRules(dir).length, 1);
    assert.equal(listRules(dir)[0].status, "dismissed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("accepting takes effect once and only from a proposal", () => {
  const dir = tempDir();
  try {
    const store = fakeStore();
    for (let i = 0; i < 3; i++) answered(store, "approved");
    proposeRules(store, T0, dir);
    const accepted = answerRule("researcher-task-update", "accepted", T0, dir);
    assert.equal(accepted.ok, true);
    assert.equal(accepted.rule.status, "accepted");
    assert.deepEqual(
      loadAcceptedRules(dir).map((rule) => rule.id),
      ["researcher-task-update"],
    );
    // Accepting twice is refused; a made-up id and a path-shaped id are refused.
    assert.equal(
      answerRule("researcher-task-update", "accepted", T0, dir).ok,
      false,
    );
    assert.equal(answerRule("nope", "accepted", T0, dir).ok, false);
    assert.equal(answerRule("../evil", "accepted", T0, dir).ok, false);
    // Dismiss revokes it.
    assert.equal(
      answerRule("researcher-task-update", "dismissed", T0, dir).ok,
      true,
    );
    assert.deepEqual(loadAcceptedRules(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an accepted rule waives low confidence for its shape only", () => {
  const rules = [
    {
      id: "researcher-task-update",
      profile: "researcher",
      op: "task.update",
      waives: "low-confidence",
    },
  ];
  const waived = decide(make(), { rules });
  assert.equal(waived.route, "auto");
  assert.equal(waived.rule, "researcher-task-update");
  // Another profile or op still queues.
  assert.equal(decide(make({ profile: "other" }), { rules }).route, "queue");
  assert.equal(decide(make({ op: "task.create" }), { rules }).route, "queue");
  // No rule applied when confidence was already enough.
  assert.equal(decide(make({ confidence: "high" }), { rules }).rule, null);
});

test("a rule never overrides irreversible, money, new recipient or pause", () => {
  const rules = [
    {
      id: "researcher-task-update",
      profile: "researcher",
      op: "task.update",
      waives: "low-confidence",
    },
    {
      id: "researcher-task-complete",
      profile: "researcher",
      op: "task.complete",
      waives: "low-confidence",
    },
  ];
  const money = decide(make({ money: true }), { rules });
  assert.equal(money.route, "queue");
  assert.deepEqual(money.reasons, ["money"]);
  const recipient = decide(make({ newRecipient: true }), { rules });
  assert.deepEqual(recipient.reasons, ["new-recipient"]);
  const paused = decide(make(), { rules, paused: true });
  assert.deepEqual(paused.reasons, ["paused"]);
  const irreversible = decide(make({ op: "task.complete" }), { rules });
  assert.deepEqual(irreversible.reasons, ["irreversible"]);
});

test("an auto action run through a rule is logged with the rule id", () => {
  const store = fakeStore();
  const rules = [
    {
      id: "researcher-task-update",
      profile: "researcher",
      op: "task.update",
      waives: "low-confidence",
    },
  ];
  recordDecision(store, "s1", decide(make(), { rules }));
  const [item] = listActions(store, T0);
  assert.equal(item.rule, "researcher-task-update");
  assert.equal(item.undo.state, "available");
});

test("a file whose name does not match its id is ignored", () => {
  const dir = tempDir();
  try {
    const store = fakeStore();
    for (let i = 0; i < 3; i++) answered(store, "approved");
    proposeRules(store, T0, dir);
    answerRule("researcher-task-update", "accepted", T0, dir);
    const real = path.join(dir, "researcher-task-update.md");
    const copy = path.join(dir, "forged.md");
    copyFileSync(real, copy);
    assert.equal(loadAcceptedRules(dir).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
