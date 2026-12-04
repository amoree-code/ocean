import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SYSTEM_DIR } from "@ocean/core/shared/paths.js";
import { createEventHub } from "@ocean/services/api/events.js";
import { createApiServer } from "@ocean/services/api/server.js";
import {
  buildActionRecord,
  decide,
} from "@ocean/work/runs/decision/decision.js";
import { recordDecision } from "@ocean/work/runs/decision/ledger.js";
import { saveUndoSnapshot } from "@ocean/work/runs/decision/undo.js";
import { recordRunState } from "@ocean/work/runs/run-ledger.js";
import { openSessionStore } from "@ocean/work/sessions/session-store.js";
import { activityFrom } from "@ocean/work/tasks/overview.js";
import {
  apiToken,
  clearApiDiscovery,
  readApiDiscovery,
  writeApiDiscovery,
} from "../dist/infrastructure/api/token-store.js";
import {
  diffLedger,
  readSnapshot,
} from "../dist/interfaces/cli/api/ledger-events.js";
import { apiRoutes } from "../dist/interfaces/cli/api/routes.js";

// T-344 (3d): the local API: auth and scopes, rate limit, body cap, unknown routes, the SSE
// stream, every read route, the approval rule on /ask, and where the token lives.

async function serve(options) {
  const events = options.events ?? createEventHub();
  const server = createApiServer({ events, ...options });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const call = (route, init = {}) =>
    fetch(`http://127.0.0.1:${port}${route}`, init);
  return {
    call,
    events,
    port,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
const bearer = (token) => ({ authorization: `Bearer ${token}` });
const ping = {
  method: "GET",
  path: "/ping",
  scope: "read",
  handler: () => ({ status: 200, body: { pong: true } }),
};
const poke = {
  method: "POST",
  path: "/poke",
  scope: "act",
  handler: ({ body }) => ({ status: 200, body: { got: body } }),
};

test("api: no token or a wrong one is 401, a scoped token is 403 outside its scope", async () => {
  const api = await serve({
    tokens: "reader@read=r-token,full-token",
    routes: [ping, poke],
  });
  try {
    assert.equal((await api.call("/ping")).status, 401);
    assert.equal(
      (await api.call("/ping", { headers: bearer("nope") })).status,
      401,
    );
    assert.equal(
      (await api.call("/ping", { headers: bearer("r-token") })).status,
      200,
    );
    const wrongScope = await api.call("/poke", {
      method: "POST",
      headers: bearer("r-token"),
      body: "{}",
    });
    assert.equal(wrongScope.status, 403);
    const full = await api.call("/poke", {
      method: "POST",
      headers: bearer("full-token"),
      body: JSON.stringify({ a: 1 }),
    });
    assert.deepEqual(await full.json(), { got: { a: 1 } });
  } finally {
    await api.close();
  }
});

test("api: an unknown route is 404 only after a login; a wrong method is 405", async () => {
  const api = await serve({ tokens: "t", routes: [ping] });
  try {
    assert.equal((await api.call("/nothing")).status, 401);
    assert.equal(
      (await api.call("/nothing", { headers: bearer("t") })).status,
      404,
    );
    assert.equal(
      (await api.call("/ping", { method: "POST", headers: bearer("t") }))
        .status,
      405,
    );
  } finally {
    await api.close();
  }
});

test("api: the rate limit is per token and per scope, and answers 429", async () => {
  const api = await serve({
    tokens: "t",
    routes: [ping, poke],
    limits: { read: 3, act: 1 },
  });
  try {
    const reads = [];
    for (let index = 0; index < 4; index += 1)
      reads.push((await api.call("/ping", { headers: bearer("t") })).status);
    assert.deepEqual(reads, [200, 200, 200, 429]);
    const act = { method: "POST", headers: bearer("t"), body: "{}" };
    assert.equal((await api.call("/poke", act)).status, 200);
    assert.equal((await api.call("/poke", act)).status, 429);
  } finally {
    await api.close();
  }
});

test("api: a body over the cap is 413, bad JSON is 400, a foreign Host is 403", async () => {
  const api = await serve({
    tokens: "t",
    routes: [poke],
    maxBodyBytes: 100,
  });
  try {
    const post = (body) =>
      api.call("/poke", { method: "POST", headers: bearer("t"), body });
    assert.equal((await post("x".repeat(500))).status, 413);
    assert.equal((await post("{not json")).status, 400);
    assert.equal((await post("{}")).status, 200);
    // A rebinding page reaches 127.0.0.1 under its own hostname.
    const { request } = await import("node:http");
    const status = await new Promise((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: api.port,
          path: "/poke",
          headers: { host: "evil.example", ...bearer("t") },
        },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      );
      req.on("error", reject);
      req.end();
    });
    assert.equal(status, 403);
  } finally {
    await api.close();
  }
});

test("api: GET /events streams ready, then a published test event, and needs read scope", async () => {
  const api = await serve({
    tokens: "reader@read=r,actor@act=a",
    routes: [poke],
  });
  try {
    assert.equal((await api.call("/events")).status, 401);
    assert.equal(
      (await api.call("/events", { headers: bearer("a") })).status,
      403,
    );
    const stream = await api.call("/events", { headers: bearer("r") });
    assert.equal(stream.status, 200);
    assert.match(stream.headers.get("content-type"), /text\/event-stream/);
    const reader = stream.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const until = async (pattern) => {
      while (!pattern.test(text)) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
    };
    await until(/event: ready/);
    api.events.publish({ type: "test", data: { n: 1 } });
    await until(/event: test/);
    assert.match(text, /event: ready/);
    assert.match(text, /event: test\ndata: {"n":1}/);
    await reader.cancel();
  } finally {
    await api.close();
  }
});

async function workspace() {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-api-"));
  const profiles = path.join(root, SYSTEM_DIR, "profiles");
  await mkdir(profiles, { recursive: true });
  await writeFile(
    path.join(profiles, "helper.json"),
    JSON.stringify({
      name: "helper",
      provider: "claude",
      role: "assistant",
      description: "Answers questions",
      skills: [],
    }),
  );
  const empty = path.join(root, "claude-projects");
  await mkdir(empty);
  process.env.OCEAN_ROOT = root;
  process.env.OCEAN_CLAUDE_PROJECTS = empty;
  process.env.OCEAN_CLAUDE_METER = path.join(root, "no-meter.json");
  return root;
}

test("api: every read route answers with a valid token", async () => {
  const root = await workspace();
  const events = createEventHub();
  const api = await serve({
    tokens: "t",
    events,
    routes: apiRoutes({ events }),
  });
  try {
    const get = async (route) => {
      const response = await api.call(route, { headers: bearer("t") });
      return { status: response.status, body: await response.json() };
    };
    for (const route of [
      "/status",
      "/profiles",
      "/profiles/helper",
      "/sessions",
      "/tasks",
      "/cost?days=1",
      "/queue",
      "/actions",
      "/runs",
      "/schedule",
      "/overview",
    ]) {
      const { status } = await get(route);
      assert.equal(status, 200, route);
    }
    assert.deepEqual((await get("/schedule")).body, { items: [] });
    assert.equal((await get("/profiles")).body.profiles[0].name, "helper");
    assert.equal((await get("/profiles/ghost")).status, 404);
    assert.deepEqual((await get("/sessions")).body, { sessions: [] });
    assert.equal((await get("/sessions?limit=0")).status, 400);
    assert.equal((await get("/cost?by=nonsense")).status, 400);
    assert.equal((await get("/tasks?project=ghost")).status, 404);
    // No saved health yet: /health says so rather than inventing a report.
    assert.equal((await get("/health")).status, 404);
    const saved = {
      day: "2026-12-01",
      opened: [],
      report: {
        status: "ok",
        counts: { fail: 0, warn: 0, info: 0 },
        findings: [],
        scorecard: [],
        generatedAt: "2026-12-01T00:00:00Z",
      },
    };
    await mkdir(path.join(root, SYSTEM_DIR, "state"), { recursive: true });
    await writeFile(
      path.join(root, SYSTEM_DIR, "state", "health.json"),
      JSON.stringify(saved),
    );
    assert.deepEqual((await get("/health")).body, saved);
    assert.equal((await get("/status")).body.health.status, "ok");
  } finally {
    await api.close();
    delete process.env.OCEAN_ROOT;
  }
});

test("api: POST /ask names the routed profile and refuses to run without approved: true", async () => {
  await workspace();
  const events = createEventHub();
  const api = await serve({
    tokens: "reader@read=r,actor@act=a",
    events,
    routes: apiRoutes({ events }),
  });
  try {
    const ask = (token, body) =>
      api.call("/ask", {
        method: "POST",
        headers: bearer(token),
        body: JSON.stringify(body),
      });
    assert.equal((await ask("r", { prompt: "hi" })).status, 403);
    assert.equal((await ask("a", {})).status, 400);
    assert.equal((await ask("a", { prompt: "x".repeat(9000) })).status, 413);
    assert.equal(
      (await ask("a", { prompt: "hi", profile: "../outside" })).status,
      400,
    );
    const preview = await ask("a", { prompt: "hi", profile: "helper" });
    assert.equal(preview.status, 428);
    const body = await preview.json();
    assert.equal(body.profile, "helper");
    assert.match(body.error, /approved: true/);
  } finally {
    await api.close();
    delete process.env.OCEAN_ROOT;
  }
});

test("api: POST /talk answers one spoken turn without approval, and checks its input", async () => {
  await workspace();
  const events = createEventHub();
  const calls = [];
  const fake = async (input) => {
    calls.push(input);
    if (input.text === "fail") return { ok: false, reason: "timeout" };
    return { ok: true, say: "هلا، شلونك؟", action: null, risky: false };
  };
  const api = await serve({
    tokens: "reader@read=r,actor@act=a",
    events,
    routes: apiRoutes({
      events,
      talk: fake,
      workDigest: async () => "Open tasks (1):\n- T-1 [active] (demo) Ship it",
    }),
  });
  try {
    const talk = (token, body) =>
      api.call("/talk", {
        method: "POST",
        headers: bearer(token),
        body: JSON.stringify(body),
      });
    assert.equal((await talk("r", { text: "hi" })).status, 403);
    assert.equal((await talk("a", {})).status, 400);
    assert.equal((await talk("a", { text: "x".repeat(2001) })).status, 413);
    assert.equal(
      (await talk("a", { text: "hi", history: [{ role: "x", text: "y" }] }))
        .status,
      400,
    );
    const history = Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 ? "ocean" : "user",
      text: `t${i}`,
    }));
    const reply = await talk("a", { text: " شلونك ", history });
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(), {
      say: "هلا، شلونك؟",
      action: null,
      risky: false,
    });
    assert.equal(calls.at(-1).text, "شلونك");
    assert.equal(calls.at(-1).history.length, 12);
    assert.match(calls.at(-1).digest, /T-1 \[active\]/);
    const failed = await talk("a", { text: "fail" });
    assert.equal(failed.status, 502);
    assert.equal((await failed.json()).reason, "timeout");
  } finally {
    await api.close();
    delete process.env.OCEAN_ROOT;
  }
});

test("api: POST /talk with stream sends each sentence as NDJSON, then the reply or the error", async () => {
  await workspace();
  const events = createEventHub();
  const calls = [];
  const fake = async (input) => {
    calls.push(input);
    if (input.text === "fail") {
      input.onSay?.("Half");
      return { ok: false, reason: "timeout" };
    }
    input.onSay?.("هلا.");
    await new Promise((r) => setTimeout(r, 20));
    input.onSay?.("شلونك؟");
    return { ok: true, say: "هلا. شلونك؟", action: null, risky: false };
  };
  const api = await serve({
    tokens: "actor@act=a",
    events,
    routes: apiRoutes({ events, talk: fake, workDigest: async () => null }),
  });
  try {
    const talk = (body) =>
      api.call("/talk", {
        method: "POST",
        headers: bearer("a"),
        body: JSON.stringify(body),
      });
    const lines = async (response) =>
      (await response.text())
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    const streamed = await talk({ text: "hi", stream: true });
    assert.equal(streamed.status, 200);
    assert.match(streamed.headers.get("content-type"), /ndjson/);
    assert.deepEqual(await lines(streamed), [
      { type: "sentence", text: "هلا." },
      { type: "sentence", text: "شلونك؟" },
      { type: "reply", say: "هلا. شلونك؟", action: null, risky: false },
    ]);
    const failed = await talk({ text: "fail", stream: true });
    assert.deepEqual(await lines(failed), [
      { type: "sentence", text: "Half" },
      { type: "error", error: "No answer", reason: "timeout" },
    ]);
    // Bad input is still a plain status, and without stream nothing listens for sentences.
    assert.equal((await talk({ stream: true })).status, 400);
    const plain = await talk({ text: "hi" });
    assert.equal(plain.status, 200);
    assert.equal(calls.at(-1).onSay, undefined);
  } finally {
    await api.close();
    delete process.env.OCEAN_ROOT;
  }
});

test("talk: say is cut into sentences while the JSON is still being written", async () => {
  const { sayStream } = await import(
    "../dist/infrastructure/providers/talk-completer.js"
  );
  const run = (deltas, end = true) => {
    const out = [];
    const s = sayStream((x) => out.push(x));
    for (const d of deltas) s.push(d);
    if (end) s.end();
    return out;
  };
  // Cut at odd places: inside the key, inside an escape, inside a \\u code.
  const json =
    '{"say": "It is 3.5 km away. She said \\"go\\" now! \\u0634\\u0644\\u0648\\u0646\\u0643\\u061f Last one", "action": null, "risky": false}';
  const pieces = [];
  for (let i = 0; i < json.length; i += 3) pieces.push(json.slice(i, i + 3));
  assert.deepEqual(run(pieces), [
    "It is 3.5 km away.",
    'She said "go" now!',
    "شلونك؟",
    "Last one",
  ]);
  // Sentences go out before the end, as soon as the next space shows the sentence is whole.
  const early = [];
  const s = sayStream((x) => early.push(x));
  s.push('```json\n{"action": null, "say": "عدك ثلاث مهام. ');
  assert.deepEqual(early, ["عدك ثلاث مهام."]);
  s.push("أهمها");
  s.push(' T-347."}');
  assert.deepEqual(early, ["عدك ثلاث مهام.", "أهمها T-347."]);
  // Plain text (the model ignored the format) is cut the same way; end() says the rest.
  assert.deepEqual(run(["Sure. I can", " do that"]), [
    "Sure.",
    "I can do that",
  ]);
  assert.deepEqual(run(["Sure. I can"], false), ["Sure."]);
  assert.deepEqual(run(['{"action": null}']), []);
});

test("talk: the prompt carries the conversation, and the reply parses with or without JSON", async () => {
  const { talkPrompt, parseTalk } = await import(
    "../dist/infrastructure/providers/talk-completer.js"
  );
  const prompt = talkPrompt(
    [
      { role: "user", text: "hi" },
      { role: "ocean", text: "hello" },
    ],
    "again",
  );
  assert.match(prompt, /Owner: hi\nOcean: hello/);
  assert.match(prompt, /Owner: again$/);
  assert.doesNotMatch(prompt, /snapshot/);
  const withDigest = talkPrompt([], "what's open?", "Open tasks (0):\n- none");
  assert.match(
    withDigest,
    /^His work right now \(read-only snapshot\):\nOpen tasks \(0\)/,
  );
  assert.match(withDigest, /Owner: what's open\?$/);
  assert.deepEqual(parseTalk('{"say": "تمام", "action": null}'), {
    say: "تمام",
    action: null,
    risky: false,
  });
  assert.deepEqual(
    parseTalk(
      '```json\n{"say":"Shall I?","action":"List open tasks","risky":false}\n```',
    ),
    { say: "Shall I?", action: "List open tasks", risky: false },
  );
  // An action without an explicit risky: false is treated as risky.
  assert.equal(parseTalk('{"say":"Ok","action":"Email Sam"}').risky, true);
  assert.deepEqual(parseTalk("Just text."), {
    say: "Just text.",
    action: null,
    risky: false,
  });
  assert.equal(parseTalk("  "), null);
});

test("talk: the work digest leads with live tasks, lists the queue and runs, and caps each list", async () => {
  const { formatWorkDigest } = await import(
    "../dist/application/talk/work-digest.js"
  );
  const now = Date.parse("2026-12-05T12:00:00Z");
  const task = (id, state, updatedMs, next = "") => ({
    id,
    title: `Task ${id}`,
    state,
    project: "demo",
    next,
    updatedMs,
  });
  const run = (runId, state, extra = {}) => ({
    runId,
    sessionId: "s",
    state,
    source: "task",
    profile: "ops",
    taskId: null,
    parentRunId: null,
    workflowId: null,
    retryOf: null,
    label: `Run ${runId}`,
    reason: null,
    costUsd: null,
    startedAt: "2026-12-05T11:30:00Z",
    updatedAt: "2026-12-05T11:50:00Z",
    ...extra,
  });
  const text = formatWorkDigest(
    {
      tasks: [
        task("T-1", "todo", 5),
        task("T-2", "done", 9),
        task("T-3", "active", 1, "Wire   the\ndigest"),
        task("T-4", "in-qa", 7),
      ],
      queue: [
        {
          actionId: "a1",
          sessionId: "s",
          reasons: [],
          queuedAt: "2026-12-05T10:00:00Z",
          action: { op: "send", target: "mail to Sam", profile: "ops" },
        },
      ],
      runs: [
        run("r1", "running"),
        run("r2", "failed", { reason: "boom" }),
        run("r3", "failed", { updatedAt: "2026-12-01T00:00:00Z" }),
        run("r5", "failed", { label: "watch", reason: "no claude" }),
        run("r6", "failed", {
          label: "watch",
          reason: "no claude",
          startedAt: "2026-12-05T11:55:00Z",
        }),
        run("r4", "done"),
      ],
    },
    now,
  );
  const lines = text.split("\n");
  assert.equal(lines[0], "Open tasks (3):");
  assert.equal(
    lines[1],
    "- T-3 [active] (demo) Task T-3 — next: Wire the digest",
  );
  assert.match(lines[2], /^- T-4 \[in-qa\]/);
  assert.match(lines[3], /^- T-1 \[todo\]/);
  assert.doesNotMatch(text, /T-2/);
  assert.match(
    text,
    /Waiting for his approval \(1\):\n- send mail to Sam for ops, queued 2 h ago/,
  );
  assert.match(
    text,
    /Running now \(1\):\n- Run r1 for ops, started 30 min ago/,
  );
  assert.match(
    text,
    /failed in the last day \(3\):\n- Run r2 .*\(boom\)\n- watch for ops, failed 2 times, last started 5 min ago \(no claude\)/,
  );
  assert.doesNotMatch(text, /r3|r4|queued to start|paused for approval/);

  const many = formatWorkDigest(
    {
      tasks: Array.from({ length: 25 }, (_, i) => task(`T-${i}`, "todo", i)),
      queue: [],
      runs: [],
    },
    now,
  );
  assert.match(many, /^Open tasks \(25\):/);
  assert.match(many, /- …and 10 more/);
  assert.match(many, /Waiting for his approval \(0\):\n- nothing/);
  assert.match(many, /Running now \(0\):\n- nothing$/);
});

test("api: POST /webhook keeps the gateway's own tokens and is absent without one", async () => {
  await workspace();
  const events = createEventHub();
  const without = await serve({
    tokens: "t",
    events,
    routes: apiRoutes({ events }),
  });
  const withGateway = await serve({
    tokens: "t",
    events,
    routes: apiRoutes({ events, gatewayToken: "gw-secret" }),
  });
  try {
    const post = (api, token) =>
      api.call("/webhook", {
        method: "POST",
        headers: token ? bearer(token) : {},
        body: "{}",
      });
    assert.equal((await post(without, "t")).status, 404);
    // The API token is not the gateway's token, and the gateway's is not the API's.
    assert.equal((await post(withGateway, "t")).status, 401);
    assert.equal((await post(withGateway, "gw-secret")).status, 400);
    assert.equal(
      (await withGateway.call("/status", { headers: bearer("gw-secret") }))
        .status,
      401,
    );
  } finally {
    await without.close();
    await withGateway.close();
    delete process.env.OCEAN_ROOT;
  }
});

test("api token: env wins, then keychain, then a 0600 file; a new one is made once", async () => {
  const root = await workspace();
  let stored = null;
  const keychain = {
    get: async () => stored,
    set: async (token) => {
      stored = token;
      return true;
    },
  };
  const first = await apiToken(keychain);
  assert.equal(first.source, "keychain");
  assert.match(first.token, /^[0-9a-f]{64}$/);
  assert.deepEqual(await apiToken(keychain), first);
  process.env.OCEAN_API_TOKEN = "from-env";
  assert.deepEqual(await apiToken(keychain), {
    token: "from-env",
    source: "env",
  });
  delete process.env.OCEAN_API_TOKEN;

  // No keychain: a file the owner alone can read, reused on the next call.
  const fallback = await apiToken(null);
  assert.equal(fallback.source, "file");
  const file = path.join(root, SYSTEM_DIR, "state", "api-token");
  if (process.platform !== "win32")
    assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await readFile(file, "utf8")).trim(), fallback.token);
  assert.deepEqual(await apiToken(null), fallback);
  delete process.env.OCEAN_ROOT;
});

test("api discovery: the file holds port and pid, never the token, and a dead pid reads as none", async () => {
  const root = await workspace();
  assert.equal(await readApiDiscovery(), null);
  await writeApiDiscovery(4747);
  const found = await readApiDiscovery();
  assert.equal(found.port, 4747);
  assert.equal(found.pid, process.pid);
  const raw = await readFile(
    path.join(root, SYSTEM_DIR, "state", "api.json"),
    "utf8",
  );
  assert.doesNotMatch(raw, /token/i);
  await writeFile(
    path.join(root, SYSTEM_DIR, "state", "api.json"),
    JSON.stringify({ port: 1, pid: 2 ** 22 + 12345, startedAt: "x" }),
  );
  assert.equal(await readApiDiscovery(), null);
  await writeApiDiscovery(4747);
  await clearApiDiscovery();
  assert.equal(await readApiDiscovery(), null);
  delete process.env.OCEAN_ROOT;
});

test("api: POST /ask with approved: true runs the routed profile through the provider", {
  skip: process.platform === "win32",
}, async () => {
  const root = await workspace();
  const bin = path.join(root, "bin");
  await mkdir(bin);
  await writeFile(
    path.join(bin, "claude"),
    '#!/bin/sh\necho \'{"type":"result","result":"FAKE-OK","is_error":false}\'\n',
    { mode: 0o755 },
  );
  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${originalPath}`;
  const events = createEventHub();
  const api = await serve({
    tokens: "a",
    events,
    routes: apiRoutes({ events }),
  });
  try {
    const response = await api.call("/ask", {
      method: "POST",
      headers: bearer("a"),
      body: JSON.stringify({
        prompt: "say ok",
        profile: "helper",
        approved: true,
      }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, "completed");
    assert.equal(body.profile, "helper");
    assert.equal(body.answer, "FAKE-OK");
    const sessions = await (
      await api.call("/sessions", { headers: bearer("a") })
    ).json();
    assert.equal(sessions.sessions[0].sessionId, body.sessionId);
  } finally {
    process.env.PATH = originalPath;
    await api.close();
    delete process.env.OCEAN_ROOT;
  }
});

test("api: /queue and /actions read the decision ledger; approve, reject and undo act on it", async () => {
  const root = await workspace();
  const events = createEventHub();
  const api = await serve({
    tokens: "t",
    events,
    routes: apiRoutes({ events }),
  });
  try {
    const call = async (route, method = "GET") => {
      const response = await api.call(route, {
        method,
        headers: bearer("t"),
      });
      return { status: response.status, body: await response.json() };
    };
    assert.deepEqual((await call("/queue")).body, { items: [] });
    const store = await openSessionStore();
    try {
      store.create({
        sessionId: "s1",
        provider: "claude",
        providerSessionId: null,
        parentSessionId: null,
        profile: "helper",
        workingDirectory: root,
        resumeData: null,
      });
      const make = (over) =>
        buildActionRecord({
          profile: "helper",
          op: "task.update",
          target: path.join(root, "t.md"),
          confidence: "high",
          ...over,
        });
      recordDecision(store, "s1", decide(make({ id: "auto-0001" })));
      recordDecision(store, "s1", decide(make({ id: "q-1", money: true })));
      recordDecision(
        store,
        "s1",
        decide(make({ id: "q-2", newRecipient: true })),
      );
    } finally {
      store.close();
    }
    const queue = (await call("/queue")).body.items;
    assert.deepEqual(
      queue.map((item) => item.actionId),
      ["q-1", "q-2"],
    );
    assert.deepEqual(queue[0].reasons, ["money"]);
    const actions = (await call("/actions")).body.items;
    assert.equal(actions[0].actionId, "auto-0001");
    assert.equal(actions[0].undo.state, "available");

    const approved = await call("/queue/q-1/approve", "POST");
    assert.equal(approved.status, 200);
    assert.ok(approved.body.grant.grantId);
    assert.equal((await call("/queue/q-1/approve", "POST")).status, 409);
    assert.equal((await call("/queue/ghost/approve", "POST")).status, 404);
    const rejected = await call("/queue/q-2/reject", "POST");
    assert.equal(rejected.body.grant, null);
    assert.deepEqual((await call("/queue")).body, { items: [] });

    // No snapshot was kept yet: the undo is refused and stays available.
    const refused = await call("/actions/auto-0001/undo", "POST");
    assert.equal(refused.status, 409);
    assert.match(refused.body.error ?? refused.body.reason ?? "", /snapshot/i);
    assert.equal(
      (await call("/actions")).body.items[0].undo.state,
      "available",
    );

    // The action wrote t.md over "old"; the snapshot lets the undo put "old" back.
    await writeFile(path.join(root, "t.md"), "new");
    await saveUndoSnapshot("auto-0001", [
      { path: path.join(root, "t.md"), before: "old" },
    ]);
    const undone = await call("/actions/auto-0001/undo", "POST");
    assert.equal(undone.status, 200);
    assert.equal(undone.body.executed, true);
    assert.equal(undone.body.undo, "restore-previous");
    assert.deepEqual(undone.body.restored, ["t.md"]);
    assert.equal(await readFile(path.join(root, "t.md"), "utf8"), "old");
    assert.equal((await call("/actions/auto-0001/undo", "POST")).status, 409);
    assert.equal((await call("/actions")).body.items[0].undo.state, "undone");
  } finally {
    await api.close();
    delete process.env.OCEAN_ROOT;
  }
});

test("api: three approvals propose a rule; /rules lists it; accept and dismiss answer it", async () => {
  const root = await workspace();
  const events = createEventHub();
  const api = await serve({
    tokens: "t",
    events,
    routes: apiRoutes({ events }),
  });
  try {
    const call = async (route, method = "GET") => {
      const response = await api.call(route, {
        method,
        headers: bearer("t"),
      });
      return { status: response.status, body: await response.json() };
    };
    assert.deepEqual((await call("/rules")).body, { items: [] });
    const store = await openSessionStore();
    try {
      store.create({
        sessionId: "s1",
        provider: "claude",
        providerSessionId: null,
        parentSessionId: null,
        profile: "helper",
        workingDirectory: root,
        resumeData: null,
      });
      for (const id of ["lc-0001", "lc-0002", "lc-0003"])
        recordDecision(
          store,
          "s1",
          decide(
            buildActionRecord({
              id,
              profile: "helper",
              op: "task.update",
              target: path.join(root, "t.md"),
              confidence: "medium",
            }),
          ),
        );
    } finally {
      store.close();
    }
    const first = await call("/queue/lc-0001/approve", "POST");
    const second = await call("/queue/lc-0002/approve", "POST");
    assert.deepEqual(
      [first.body.proposedRules, second.body.proposedRules],
      [[], []],
    );
    const third = await call("/queue/lc-0003/approve", "POST");
    assert.deepEqual(third.body.proposedRules, ["helper-task-update"]);
    const listed = (await call("/rules")).body.items;
    assert.equal(listed[0].status, "proposed");
    const file = path.join(root, SYSTEM_DIR, "rules", "helper-task-update.md");
    assert.match(await readFile(file, "utf8"), /status: proposed/);
    assert.equal((await call("/rules/ghost/accept", "POST")).status, 404);
    const accepted = await call("/rules/helper-task-update/accept", "POST");
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.rule.status, "accepted");
    assert.equal(
      (await call("/rules/helper-task-update/accept", "POST")).status,
      409,
    );
    assert.match(await readFile(file, "utf8"), /status: accepted/);
    const dismissed = await call("/rules/helper-task-update/dismiss", "POST");
    assert.equal(dismissed.body.rule.status, "dismissed");
  } finally {
    await api.close();
    delete process.env.OCEAN_ROOT;
  }
});

test("api: /runs lists every run with its state; /runs/:id reads one; bad filters are 400", async () => {
  await workspace();
  const events = createEventHub();
  const api = await serve({
    tokens: "t",
    events,
    routes: apiRoutes({ events }),
  });
  try {
    const get = async (route) => {
      const response = await api.call(route, { headers: bearer("t") });
      return { status: response.status, body: await response.json() };
    };
    assert.equal((await get("/runs")).body.runs.length, 0);
    const store = await openSessionStore();
    try {
      for (const id of ["s1", "s2"])
        store.create({
          sessionId: id,
          provider: "claude",
          providerSessionId: null,
          parentSessionId: null,
          profile: "helper",
          workingDirectory: "/tmp",
          resumeData: null,
        });
      recordRunState(store, "s1", {
        runId: "s1",
        state: "running",
        source: "schedule",
        profile: "helper",
        label: "morning",
      });
      recordRunState(store, "s1", { runId: "s1", state: "done" });
      recordRunState(store, "s2", {
        runId: "s2",
        state: "running",
        source: "ask",
        profile: "helper",
      });
      recordRunState(store, "s2", {
        runId: "s2",
        state: "failed",
        reason: "provider exited with code 1",
      });
    } finally {
      store.close();
    }
    const all = (await get("/runs")).body;
    assert.deepEqual(all.runs.map((run) => run.runId).sort(), ["s1", "s2"]);
    assert.deepEqual(
      all.board.done.map((run) => run.runId),
      ["s1"],
    );
    assert.deepEqual(
      all.board.failed.map((run) => run.runId),
      ["s2"],
    );
    assert.deepEqual(
      (await get("/runs?source=schedule")).body.runs.map((run) => run.runId),
      ["s1"],
    );
    assert.equal(
      (await get("/runs?state=failed")).body.runs[0].reason,
      "provider exited with code 1",
    );
    assert.equal((await get("/runs/s1")).body.label, "morning");
    assert.equal((await get("/runs/ghost")).status, 404);
    assert.equal((await get("/runs?state=bogus")).status, 400);
    assert.equal((await get("/runs?source=bogus")).status, 400);
    assert.equal((await get("/runs?limit=0")).status, 400);
  } finally {
    await api.close();
  }
});

test("api: /overview lists every project's tasks without goal text, counts projects, and reads note activity", async () => {
  const root = await workspace();
  const task = async (project, id, fields, body = "") => {
    const dir = path.join(root, "04-projects", project, "tasks", id);
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "task.md"),
      `---\nid: ${id}\n${fields}\n---\n\n## Objective\n\nSECRET GOAL ${body}\n`,
    );
  };
  await task(
    "alpha",
    "T-1",
    "title: One\nstate: active\nupdated: 2026-12-01T10:00:00Z",
  );
  await task("alpha", "T-2", "title: Two");
  await task("beta", "T-1", "title: Other\nstate: done");
  const events = createEventHub();
  const api = await serve({
    tokens: "t",
    events,
    routes: apiRoutes({ events }),
  });
  try {
    const response = await api.call("/overview", { headers: bearer("t") });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.projectCount, 2);
    assert.deepEqual(
      body.tasks.map((t) => [t.project, t.id, t.state]),
      [
        ["alpha", "T-1", "active"],
        ["alpha", "T-2", "todo"],
        ["beta", "T-1", "done"],
      ],
    );
    assert.equal(body.tasks[0].updatedMs, Date.parse("2026-12-01T10:00:00Z"));
    assert.equal(JSON.stringify(body).includes("SECRET GOAL"), false);
    // Three notes were just created: they land on today, the last of 364 days.
    assert.equal(body.activity.levels.length, 364);
    assert.equal(body.activity.today >= 3, true);
    assert.equal(body.activity.streak >= 1, true);
    assert.equal((await api.call("/overview")).status, 401);
  } finally {
    await api.close();
    delete process.env.OCEAN_ROOT;
  }
});

test("activityFrom: one level per day, today last, empty is all zero", () => {
  const now = new Date(2026, 11, 3, 15, 0, 0).getTime();
  const day = 864e5;
  const empty = activityFrom([], now);
  assert.deepEqual(
    [empty.total, empty.streak, empty.best, empty.today],
    [0, 0, 0, 0],
  );
  const some = activityFrom([now, now - 1000, now - day, now - 400 * day], now);
  assert.equal(some.total, 3);
  assert.equal(some.today, 2);
  assert.equal(some.streak, 2);
  assert.equal(some.best, 2);
  assert.equal(some.levels[363], 4);
  assert.equal(some.levels[362], 2);
});

test("api events: a ledger change publishes queue, run and cost events with ids only", () => {
  const run = (state) => ({ state, source: "ask", profile: "helper" });
  const before = { queue: ["a1"], runs: new Map([["r1", run("running")]]) };
  assert.deepEqual(diffLedger(before, before), []);
  const after = {
    queue: ["a1", "a2"],
    runs: new Map([
      ["r1", run("done")],
      ["r2", run("running")],
    ]),
  };
  assert.deepEqual(
    diffLedger(before, after).map((e) => e.type),
    ["queue", "run", "cost", "run"],
  );
  const queue = diffLedger(before, after)[0];
  assert.deepEqual(queue.data, { count: 2, ids: ["a1", "a2"] });
});

test("api events: a workspace with no session database reads as an empty ledger, so the first run is announced", async () => {
  await workspace();
  const empty = await readSnapshot();
  assert.deepEqual(empty, { queue: [], runs: new Map() });
  const run = { state: "running", source: "ask", profile: "helper" };
  const events = diffLedger(empty, { queue: [], runs: new Map([["r1", run]]) });
  assert.deepEqual(
    events.map((e) => e.type),
    ["run"],
  );
});

test("setup: the background service plist carries a PATH that finds the model CLIs", async () => {
  const { servicePathDirs, macStartupPlist } = await import(
    "../dist/interfaces/cli/setup-command.js"
  );
  const dirs = servicePathDirs(
    "/a/bin:/x/fnm_multishells/1_2/bin:relative:/a/bin",
    "/h/owner",
  );
  assert.deepEqual(dirs.slice(0, 1), ["/a/bin"]);
  assert.ok(!dirs.some((d) => d.includes("multishell")));
  assert.ok(dirs.includes("/h/owner/.local/bin"));
  assert.ok(dirs.includes("/usr/bin"));
  assert.equal(new Set(dirs).size, dirs.length);
  const plist = macStartupPlist("com.ocean.runtime", "/n", "/e", "/r", dirs);
  assert.match(plist, /<key>EnvironmentVariables<\/key><dict><key>PATH<\/key>/);
  assert.match(plist, /\/h\/owner\/\.local\/bin/);
  assert.match(plist, /<key>KeepAlive<\/key><true\/>/);
});
