import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const A = require("../web/approvals-core.js");
const X = globalThis.OceanActions;

// A fake request that records each call and answers with `reply`.
const recorder = (reply) => {
  const calls = [];
  const request = async (path, method, body) => {
    calls.push([path, method, body]);
    return reply;
  };
  return { calls, request };
};

test("each action posts to its path, with the id encoded", async () => {
  const want = {
    approve: "/queue/a%2Fb/approve",
    reject: "/queue/a%2Fb/reject",
    undo: "/actions/a%2Fb/undo",
    accept: "/rules/a%2Fb/accept",
    dismiss: "/rules/a%2Fb/dismiss",
  };
  for (const [op, path] of Object.entries(want)) {
    const r = recorder({ ok: true, status: 200, json: {} });
    assert.deepEqual(await X.run(r.request, op, "a/b"), {
      ok: true,
      op,
      error: null,
    });
    assert.deepEqual(r.calls, [[path, "POST", {}]]);
  }
});

test("a failure carries the API's message, else the status, else null", async () => {
  const run = (reply) => X.run(recorder(reply).request, "approve", "1");
  assert.equal(
    (await run({ ok: false, status: 409, json: { error: "gone" } })).error,
    "gone",
  );
  assert.equal((await run({ ok: false, status: 500, json: null })).error, 500);
  assert.equal((await run({ ok: false, status: 0 })).error, null);
});

test("an unknown action sends nothing", async () => {
  const r = recorder({ ok: true });
  const out = await X.run(r.request, "delete", "1");
  assert.equal(out.ok, false);
  assert.deepEqual(r.calls, []);
});

test("the card and popover decide through the same call as the dashboard", async () => {
  const r = recorder({ ok: true, status: 200, json: {} });
  const item = { actionId: "q 7", action: {} };
  const out = await A.decide(r.request, item, "reject");
  assert.deepEqual(r.calls, [["/queue/q%207/reject", "POST", {}]]);
  assert.deepEqual(A.decideNote(out), { text: "Rejected" });
  assert.deepEqual(A.decideNote({ ok: true, op: "approve" }), {
    text: "Approved",
  });
  assert.deepEqual(A.decideNote({ ok: false, op: "approve", error: 409 }), {
    text: "Failed: {0}",
    arg: 409,
  });
});

test("the dashboard labels are unchanged", () => {
  assert.deepEqual(
    Object.keys(X.OPS).map((op) => X.label(op)),
    [
      "Approve",
      "Reject",
      "Undo",
      "Keep rule",
      "Drop rule",
      "Stop run",
      "Retry run",
    ],
  );
});
