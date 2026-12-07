import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { addLesson, readLesson } from "@ocean/brain/memory/lessons.js";
import { createEventHub } from "@ocean/services/api/events.js";
import { createApiServer } from "@ocean/services/api/server.js";
import {
  readClientState,
  repairClients,
} from "../dist/application/clients/clients.js";
import {
  aiToolsRoutes,
  connectorUsers,
} from "../dist/interfaces/cli/api/ai-tools-routes.js";
import { connectorsDir } from "../dist/interfaces/cli/connectors-command.js";

// T-349: the AI tools routes, on a synthetic home: no real client config is ever read or written.

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

async function setup() {
  const home = await mkdtemp(path.join(os.tmpdir(), "ocean-aitools-"));
  // Server rules, connectors, MCP servers and lessons live under the Ocean root: keep it here.
  process.env.OCEAN_ROOT = path.join(home, "ocean");
  const config = path.join(home, ".claude.json");
  await writeFile(config, json({ mcpServers: { other: { command: "x" } } }));
  await mkdir(path.join(home, ".claude"), { recursive: true });
  const env = {
    home,
    pathDirs: [],
    appDirs: [],
    entry: {
      command: "/opt/test/node",
      args: ["/release/current/dist/main.js", "mcp", "serve"],
    },
    market: new Map(),
    gateway: { clients: new Set(), entry: { command: "g", args: [] } },
  };
  const server = createApiServer({
    events: createEventHub(),
    tokens: "t",
    limits: { read: 100, act: 100 },
    routes: aiToolsRoutes({
      clientEnv: () => env,
    }),
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const call = async (route, body) => {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}${route}`,
      {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: "Bearer t" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    return { status: response.status, body: await response.json() };
  };
  return {
    env,
    config,
    call,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

test("ai tools: a client change needs confirmation, then connects, undoes and disconnects", async () => {
  const api = await setup();
  const read = () => readFile(api.config, "utf8");
  try {
    const before = await read();
    const asked = await api.call("/clients/claude-code/enable", {});
    assert.equal(asked.status, 428);
    assert.ok(asked.body.changes.some((item) => item.change === "set ocean"));
    assert.equal(await read(), before, "a preview writes nothing");

    const on = await api.call("/clients/claude-code/enable", {
      confirmed: true,
    });
    assert.equal(on.status, 200);
    assert.ok(JSON.parse(await read()).mcpServers.ocean);
    assert.ok((await readClientState()).approved["claude-code"]);

    const list = await api.call("/clients");
    const row = list.body.clients.find((item) => item.client === "claude-code");
    assert.equal(row.connected, "yes");
    assert.equal(row.wired, true);

    const undone = await api.call("/clients/restore", { batch: on.body.batch });
    assert.equal(undone.status, 200);
    assert.equal(JSON.parse(await read()).mcpServers.ocean, undefined);
    assert.equal((await readClientState()).approved["claude-code"], undefined);

    await api.call("/clients/claude-code/enable", { confirmed: true });
    const connected = await read();
    const preview = await api.call("/clients/claude-code/disable", {});
    assert.equal(preview.status, 428);
    assert.ok(
      preview.body.changes.some((item) => item.change === "remove ocean"),
    );
    assert.equal(await read(), connected, "a preview writes nothing");

    const settings = path.join(api.env.home, ".claude", "settings.json");
    assert.match(await readFile(settings, "utf8"), /hook session-start/);
    const off = await api.call("/clients/claude-code/disable", {
      confirmed: true,
    });
    assert.equal(off.status, 200);
    const after = JSON.parse(await read()).mcpServers;
    assert.deepEqual(Object.keys(after), ["other"], "only Ocean's entry goes");
    assert.doesNotMatch(await readFile(settings, "utf8"), /hook session-start/);
    await repairClients(api.env);
    assert.equal(JSON.parse(await read()).mcpServers.ocean, undefined);
  } finally {
    await api.close();
  }
});

test("ai tools: unknown ids and bad input are refused", async () => {
  const api = await setup();
  try {
    const status = async (route, body) => (await api.call(route, body)).status;
    assert.equal(
      await status("/clients/nope/enable", { confirmed: true }),
      404,
    );
    assert.equal(await status("/clients/claude-code/gateway", {}), 400);
    assert.equal(await status("/clients/restore", {}), 400);
    assert.equal(await status("/clients/restore", { batch: "none" }), 404);
    assert.equal(
      await status("/skills/missing/review", { verdict: "promoted" }),
      404,
    );
    assert.equal(await status("/skills/missing/review", {}), 400);
  } finally {
    await api.close();
  }
});

test("ai tools: server access, connectors, MCP and lesson review", async () => {
  const api = await setup();
  try {
    const allowed = await api.call(
      "/clients/claude-code/servers/demo/allow",
      {},
    );
    assert.deepEqual(allowed.body.servers, { allow: ["demo"] });
    const unset = await api.call("/clients/claude-code/servers/demo/unset", {});
    assert.deepEqual(unset.body.servers, {});

    assert.equal((await api.call("/connectors")).status, 200);
    assert.deepEqual((await api.call("/mcp")).body.servers, []);

    await addLesson({
      id: "demo-lesson",
      title: "Demo",
      body: "Do the thing.",
    });
    const skills = await api.call("/skills");
    assert.equal(skills.body.lessons[0].status, "candidate");
    const reviewed = await api.call("/skills/demo-lesson/review", {
      verdict: "rejected",
    });
    assert.equal(reviewed.status, 200);
    assert.equal((await readLesson("demo-lesson")).status, "retired");
  } finally {
    await api.close();
  }
});

test("ai tools: a file Ocean will not rewrite is named, not reported as done", async () => {
  const api = await setup();
  try {
    await writeFile(api.config, '{"mcpServers":{}}');
    const asked = await api.call("/clients/claude-code/enable", {});
    assert.match(asked.body.left.join(), /by hand/);
    const on = await api.call("/clients/claude-code/enable", {
      confirmed: true,
    });
    assert.match(on.body.left.join(), /by hand/);
  } finally {
    await api.close();
  }
});

test("ai tools: a connector's users are the profiles it lists and the ones that name it, once each", () => {
  const row = { id: "notion", title: "Notion", profiles: ["b"] };
  const profiles = [
    { name: "b", connectors: ["notion"] },
    { name: "a", connectors: ["notion"] },
    { name: "c", connectors: ["other"] },
  ];
  assert.deepEqual(connectorUsers(row, profiles), ["a", "b"]);
  assert.deepEqual(connectorUsers(row, []), ["b"]);
});

test("ai tools: /connectors reports who uses a connector and that its keychain secret is missing", async () => {
  const api = await setup();
  try {
    await mkdir(connectorsDir(), { recursive: true });
    await writeFile(
      path.join(connectorsDir(), "gapdemo.json"),
      json({
        id: "gapdemo",
        title: "Gap demo",
        kind: "composio",
        source: "composio:gapdemo",
        profiles: ["zeta"],
        auth: { type: "keychain", service: "ocean-test-no-such-service-0001" },
      }),
    );
    const row = (await api.call("/connectors")).body.connectors.find(
      (c) => c.id === "gapdemo",
    );
    assert.ok(row, "the connector is listed");
    assert.ok(row.usedBy.includes("zeta"));
    // Only macOS can check the keychain; elsewhere it is unknown, never "missing".
    assert.equal(row.signedIn, process.platform === "darwin" ? false : null);
  } finally {
    await api.close();
  }
});
