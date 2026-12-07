// The fixture service and its guard. Every call here goes to the fixture: the guard refuses the
// real service's port, and the test checks that each request the flow made was recorded there.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  DEFAULT_PORT,
  guard,
  queueItem,
  realPort,
  startFixture,
} from "./fixture/server.mjs";

test("the guard refuses the real port and the default one", () => {
  assert.throws(() => guard(DEFAULT_PORT, null), /refusing/);
  assert.throws(() => guard(4800, 4800), /refusing/);
  assert.doesNotThrow(() => guard(51234, 4800));
});

test("realPort reads api.json and survives a missing or bad file", () => {
  const root = mkdtempSync(join(tmpdir(), "ocean-fixture-"));
  assert.equal(realPort(root), null);
  mkdirSync(join(root, "bridge/state"), { recursive: true });
  writeFileSync(
    join(root, "bridge/state/api.json"),
    JSON.stringify({ port: 4800, pid: 1 }),
  );
  assert.equal(realPort(root), 4800);
  writeFileSync(join(root, "bridge/state/api.json"), "{bad");
  assert.equal(realPort(root), null);
});

test("approve, reject and ask run against the fixture only", async () => {
  const f = await startFixture({
    items: [queueItem(), queueItem({ money: true })],
  });
  try {
    assert.notEqual(f.port, DEFAULT_PORT);
    assert.notEqual(f.port, realPort());
    const call = async (path, method = "GET", body) => {
      const res = await fetch(`http://127.0.0.1:${f.port}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${f.token}`,
          "content-type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, json: await res.json() };
    };
    const noToken = await fetch(`http://127.0.0.1:${f.port}/queue`);
    assert.equal(noToken.status, 401);

    const [first, second] = (await call("/queue")).json.items;
    assert.equal(
      (await call(`/queue/${first.actionId}/approve`, "POST", {})).status,
      200,
    );
    assert.equal(
      (await call(`/queue/${second.actionId}/reject`, "POST", {})).status,
      200,
    );
    assert.equal(
      (await call(`/queue/${first.actionId}/approve`, "POST", {})).status,
      404,
    );
    assert.deepEqual((await call("/queue")).json.items, []);
    assert.deepEqual(
      f.state.decided.map((d) => d.decision),
      ["approved", "rejected"],
    );

    const asked = await call("/ask", "POST", { prompt: "hello" });
    assert.equal(asked.status, 428);
    assert.equal(asked.json.profile, "fixture");
    const ran = await call("/ask", "POST", {
      prompt: "hello",
      approved: true,
      profile: "fixture",
    });
    assert.equal(ran.status, 200);

    // Every request the flow made reached the fixture, in order.
    assert.deepEqual(
      f.state.requests.map(
        (r) => `${r.method} ${r.path.replace(/fixture-\d+/, "ID")}`,
      ),
      [
        "GET /queue",
        "GET /queue",
        "POST /queue/ID/approve",
        "POST /queue/ID/reject",
        "POST /queue/ID/approve",
        "GET /queue",
        "POST /ask",
        "POST /ask",
      ],
    );
  } finally {
    await f.close();
  }
});

test("the event stream says ready, then queue on a change", async () => {
  const f = await startFixture();
  try {
    const res = await fetch(`http://127.0.0.1:${f.port}/events`, {
      headers: { authorization: `Bearer ${f.token}` },
    });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const until = async (word) => {
      while (!text.includes(word))
        text += decoder.decode((await reader.read()).value);
    };
    await until("event: ready");
    f.add(queueItem());
    await until("event: queue");
    await reader.cancel();
  } finally {
    await f.close();
  }
});

test("what the eye reads: runs, pause and cost, with run and pause events", async () => {
  const f = await startFixture();
  try {
    const call = async (path, method = "GET") => {
      const res = await fetch(`http://127.0.0.1:${f.port}${path}`, {
        method,
        headers: { authorization: `Bearer ${f.token}` },
      });
      return res.json();
    };
    const res = await fetch(`http://127.0.0.1:${f.port}/events`, {
      headers: { authorization: `Bearer ${f.token}` },
    });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const until = async (word) => {
      while (!text.includes(word))
        text += decoder.decode((await reader.read()).value);
    };
    await until("event: ready");

    f.run("running");
    await until("event: run");
    assert.equal((await call("/runs?state=running")).runs.length, 1);
    assert.equal(f.run("failed").state, "failed");
    assert.equal((await call("/runs?state=running")).runs.length, 0);
    assert.equal(f.run("done"), null);

    assert.equal((await call("/pause")).paused, false);
    assert.equal((await call("/pause", "POST")).paused, true);
    await until("event: paused");
    assert.equal((await call("/resume", "POST")).paused, false);
    await until("event: resumed");

    const cost = await call("/cost?days=1&by=day");
    assert.equal(cost.groups.length, 1);
    await reader.cancel();
  } finally {
    await f.close();
  }
});

test("the fixture serves AI tools in memory: preview first, connect, restore", async () => {
  const f = await startFixture();
  try {
    const call = async (path, method = "GET", body) => {
      const res = await fetch(`http://127.0.0.1:${f.port}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${f.token}`,
          "content-type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, json: await res.json() };
    };
    const list = (await call("/clients")).json.clients;
    assert.deepEqual(
      list.map((c) => [c.client, c.wired, c.status]),
      [
        ["claude-code", false, "current"],
        ["codex", true, "change"],
        ["aider", false, "current"],
      ],
    );
    // A read shows what would change, and changes nothing.
    const one = await call("/clients/claude-code");
    assert.equal(one.json.enable.changes.length, 1);
    assert.equal((await call("/clients")).json.clients[0].wired, false);
    // A change without a confirmation is only the preview.
    const asked = await call("/clients/claude-code/enable", "POST", {});
    assert.equal(asked.status, 428);
    assert.equal((await call("/clients")).json.clients[0].wired, false);
    const done = await call("/clients/claude-code/enable", "POST", {
      confirmed: true,
    });
    assert.equal(done.status, 200);
    assert.equal((await call("/clients")).json.clients[0].wired, true);
    await call("/clients/restore", "POST", { batch: done.json.batch });
    assert.equal((await call("/clients")).json.clients[0].wired, false);
  } finally {
    await f.close();
  }
});
