import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SYSTEM_DIR } from "@ocean/core/shared/paths.js";
import { createEventHub } from "@ocean/services/api/events.js";
import { createApiServer } from "@ocean/services/api/server.js";
import {
  apiToken,
  clearApiDiscovery,
  readApiDiscovery,
  writeApiDiscovery,
} from "../dist/infrastructure/api/token-store.js";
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
    ]) {
      const { status } = await get(route);
      assert.equal(status, 200, route);
    }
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
    '#!/bin/sh\necho \'{"result":"FAKE-OK","is_error":false}\'\n',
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
