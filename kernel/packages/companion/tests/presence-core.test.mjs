import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const P = require("../web/presence-core.js");

const live = (over = {}) => ({
  connection: "live",
  needs_you: 0,
  paused: false,
  running: 0,
  ...over,
});

test("an unreachable service is never shown as a calm eye", () => {
  assert.equal(
    P.eyeState({ connection: "offline", needs_you: 3 }).state,
    "offline",
  );
  assert.equal(P.eyeState({ connection: "no_token" }).state, "offline");
  assert.equal(P.eyeState({ connection: "connecting" }).state, "connecting");
  assert.equal(P.eyeState(null).state, "connecting");
});

test("states follow the plan's order: paused, error, listening, speaking, needs you, working, idle", () => {
  const now = 1_000_000;
  assert.equal(
    P.eyeState(live({ paused: true, needs_you: 2 })).state,
    "paused",
  );
  assert.equal(
    P.eyeState(live({ needs_you: 2 }), { failedAt: now - 5_000, now }).state,
    "error",
  );
  assert.equal(
    P.eyeState(live(), { failedAt: now - P.ERROR_MS, now }).state,
    "idle",
  );
  assert.equal(
    P.eyeState(live({ needs_you: 1 }), { listening: true }).state,
    "listening",
  );
  assert.equal(
    P.eyeState(live({ needs_you: 1 }), { speaking: true }).state,
    "speaking",
  );
  const needs = P.eyeState(live({ needs_you: 2, running: 1 }));
  assert.deepEqual(needs, { state: "needs-you", count: 2 });
  assert.equal(P.eyeState(live({ running: 1 })).state, "working");
  assert.equal(P.eyeState(live()).state, "idle");
  for (const s of [
    "offline",
    "connecting",
    "paused",
    "error",
    "listening",
    "speaking",
    "needs-you",
    "working",
    "idle",
  ])
    assert.ok(P.LABELS[s], s);
});

test("hide while idle hides only the idle eye", () => {
  const get = (id) => id === "presence.hideWhenIdle";
  assert.equal(P.hideWhileIdle(get, "idle"), true);
  assert.equal(P.hideWhileIdle(get, "needs-you"), false);
  assert.equal(P.hideWhileIdle(get, "offline"), false);
  assert.equal(
    P.hideWhileIdle(() => false, "idle"),
    false,
  );
});

test("a growing queue, a lost service and finished or failed runs make bubbles", () => {
  assert.equal(
    P.bubbleForHub(live(), live({ needs_you: 1 })).text,
    "1 item needs you",
  );
  const two = P.bubbleForHub(live({ needs_you: 1 }), live({ needs_you: 3 }));
  assert.deepEqual(
    [two.kind, two.text, two.args],
    ["needsYou", "{0} items need you", [3]],
  );
  assert.equal(
    P.bubbleForHub(live({ needs_you: 2 }), live({ needs_you: 1 })),
    null,
  );
  assert.equal(
    P.bubbleForHub(live(), { connection: "offline" }).kind,
    "errors",
  );
  assert.equal(
    P.bubbleForHub({ connection: "connecting" }, { connection: "offline" }),
    null,
  );
  const done = P.bubbleForRun({ state: "done", runId: "r1", label: "T-347" });
  assert.deepEqual([done.kind, done.args], ["runs", ["T-347"]]);
  assert.equal(P.bubbleForRun({ state: "failed", runId: "r2" }).kind, "errors");
  assert.equal(P.bubbleForRun({ state: "running", runId: "r3" }), null);
});

test("bubbles respect the mode, each kind's switch, quiet hours and the gap", () => {
  const values = {
    "presence.mode": "bubbles",
    "presence.bubbleNeedsYou": true,
    "presence.bubbleRuns": false,
    "presence.bubbleErrors": true,
    "presence.bubbleGap": 30,
    "approvals.quiet": false,
    "approvals.quietFrom": "22:00",
    "approvals.quietTo": "08:00",
  };
  const getter =
    (over = {}) =>
    (id) =>
      ({ ...values, ...over })[id];
  const noon = new Date(2026, 11, 3, 12, 0, 0);
  const needs = { kind: "needsYou" };
  assert.equal(P.allowBubble(getter(), needs, null, noon), true);
  assert.equal(P.allowBubble(getter(), { kind: "runs" }, null, noon), false);
  assert.equal(
    P.allowBubble(getter({ "presence.mode": "floating" }), needs, null, noon),
    false,
  );
  assert.equal(
    P.allowBubble(getter(), needs, noon.getTime() - 10_000, noon),
    false,
  );
  assert.equal(
    P.allowBubble(getter(), needs, noon.getTime() - 30_000, noon),
    true,
  );
  // Errors are not held back by the gap.
  assert.equal(
    P.allowBubble(getter(), { kind: "errors" }, noon.getTime() - 1_000, noon),
    true,
  );
  const night = new Date(2026, 11, 3, 23, 0, 0);
  assert.equal(
    P.allowBubble(getter({ "approvals.quiet": true }), needs, null, night),
    false,
  );
  assert.equal(P.allowBubble(getter(), null, null, noon), false);
});

test("eye sizes and today's cost", () => {
  assert.equal(P.eyePx("small"), 36);
  assert.equal(P.eyePx("nope"), P.eyePx("medium"));
  const json = {
    groups: [
      { key: "2026-12-02", cost: 1.5 },
      { key: "2026-12-03", cost: 0.42 },
    ],
  };
  assert.equal(P.costToday(json, "2026-12-03"), 0.42);
  assert.equal(P.costToday(json, "2026-12-04"), 0);
  assert.equal(P.costToday({}, "2026-12-03"), null);
});
