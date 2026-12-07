// A stand-in for the Ocean API (T-347 S6), for tests and for running the app by hand without
// touching the real service: /overview, /queue with approve and reject in memory, /ask with its
// 428 step, and /events (SSE). It records every request. S7 adds what the eye reads: runs
// (started, finished or failed from the fixture terminal), /pause and /resume, and /cost.
//
// The guard: it listens on a random port and refuses to run on the real service's port (from
// bridge/state/api.json) or on the default 4747. The app's own guard (Rust, debug builds only)
// refuses the same ports from its side.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_PORT = 4747;

// The real service's port, or null when api.json is missing or unreadable.
export function realPort(
  root = process.env.OCEAN_ROOT || join(homedir(), "ocean"),
) {
  try {
    const port = JSON.parse(
      readFileSync(join(root, "bridge/state/api.json"), "utf8"),
    ).port;
    return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
  } catch {
    return null;
  }
}

// Throws when `port` could be the real service.
export function guard(port, real = realPort()) {
  if (port === DEFAULT_PORT || (real !== null && port === real))
    throw new Error(
      `refusing port ${port}: it is the real Ocean service's port`,
    );
}

let counter = 0;
export function queueItem(overrides = {}) {
  counter += 1;
  return {
    actionId: `fixture-${counter}`,
    queuedAt: new Date().toISOString(),
    action: {
      op: "send_email",
      target: `fixture-recipient-${counter}`,
      profile: "fixture",
      reversible: true,
      money: false,
      newRecipient: false,
      confidence: 0.9,
      ...overrides,
    },
  };
}

const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const readBody = (req) =>
  new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : null);
      } catch {
        resolve(null);
      }
    });
  });

// What /clients returns, shaped like the real route (GET /clients), for three tools: one off, one
// that needs repair, one the service cannot connect.
const fixtureClients = () => [
  fixtureClient("claude-code", "Claude Code", { wired: false }),
  fixtureClient("codex", "Codex CLI", { status: "change" }),
  fixtureClient("aider", "Aider", { tier: "context-file", wired: false }),
];
function fixtureClient(client, label, over = {}) {
  return {
    client,
    label,
    tier: "supported",
    connected: "yes",
    trigger: "hook",
    triggered: "yes",
    captured: "yes",
    lastCall: {},
    recentCalls: 0,
    notes: [],
    status: "current",
    file: `/fixture/${client}.json`,
    gateway: false,
    wired: true,
    watcher: null,
    ...over,
  };
}

export async function startFixture({ items = [], real = realPort() } = {}) {
  const token = randomBytes(16).toString("hex");
  const state = {
    items: [...items],
    requests: [],
    decided: [],
    runs: [],
    paused: false,
    clients: fixtureClients(),
    batches: {},
  };
  const streams = new Set();

  const publish = (type, data) => {
    for (const res of streams)
      res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    const body = req.method === "GET" ? null : await readBody(req);
    state.requests.push({ method: req.method, path: url.pathname, body });
    if (req.headers.authorization !== `Bearer ${token}`)
      return json(res, 401, { error: "Unauthorized" });

    const route = `${req.method} ${url.pathname}`;
    const decide = /^POST \/queue\/([^/]+)\/(approve|reject)$/.exec(route);
    if (decide) {
      const id = decodeURIComponent(decide[1]);
      const at = state.items.findIndex((i) => i.actionId === id);
      if (at < 0) return json(res, 404, { error: "Not in the queue" });
      state.items.splice(at, 1);
      const decision = decide[2] === "approve" ? "approved" : "rejected";
      state.decided.push({ id, decision });
      publish("queue", { id, decision });
      return json(res, 200, { actionId: id, decision });
    }
    const client = /^(GET|POST) \/clients\/([^/]+)(?:\/(enable))?$/.exec(route);
    if (client && client[2] !== "restore") {
      const id = decodeURIComponent(client[2]);
      const row = state.clients.find((c) => c.client === id);
      if (!row) return json(res, 404, { error: "No such client" });
      const preview = {
        changes: [{ file: row.file, change: "add the Ocean MCP entry" }],
        left: [],
      };
      if (client[1] === "GET" && !client[3])
        return json(res, 200, { ...row, enable: preview });
      if (client[1] === "POST" && client[3] === "enable") {
        if (body?.confirmed !== true)
          return json(res, 428, {
            error: "Confirm to change this client",
            client: id,
            action: "enable",
            ...preview,
          });
        const before = { ...row };
        Object.assign(row, { wired: true, status: "current" });
        const batch = `fixture-batch-${state.requests.length}`;
        state.batches[batch] = before;
        return json(res, 200, { batch, results: [], left: [] });
      }
    }
    switch (route) {
      case "POST /clients/restore": {
        const before = state.batches[body?.batch];
        if (!before) return json(res, 404, { error: "No such batch" });
        Object.assign(
          state.clients.find((c) => c.client === before.client),
          before,
        );
        delete state.batches[body.batch];
        return json(res, 200, { batch: body.batch, restored: true });
      }
      case "GET /clients":
        return json(res, 200, { clients: state.clients });
      case "GET /events":
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
        });
        res.write("event: ready\ndata: {}\n\n");
        streams.add(res);
        req.on("close", () => streams.delete(res));
        return;
      case "GET /overview":
        return json(res, 200, { tasks: [], projectCount: 0, activity: null });
      case "GET /queue":
        return json(res, 200, { items: state.items });
      case "GET /pause":
        return json(res, 200, { paused: state.paused });
      case "POST /pause":
      case "POST /resume":
        state.paused = route === "POST /pause";
        publish(state.paused ? "paused" : "resumed", { paused: state.paused });
        return json(res, 200, { paused: state.paused });
      case "GET /cost":
        return json(res, 200, {
          groups: [{ key: new Date().toISOString().slice(0, 10), cost: 0.42 }],
        });
      case "GET /actions":
      case "GET /rules":
      case "GET /profiles":
      case "GET /schedule":
        return json(res, 200, { items: [] });
      case "GET /runs": {
        const want = url.searchParams.get("state");
        return json(res, 200, {
          runs: state.runs.filter((r) => !want || r.state === want),
        });
      }
      case "POST /ask": {
        if (typeof body?.prompt !== "string" || !body.prompt.trim())
          return json(res, 400, { error: "prompt is required" });
        const profile = body.profile || "fixture";
        if (body.approved !== true)
          return json(res, 428, {
            error: "Approval required: resend with approved: true",
            profile,
            why: ["fixture routing"],
          });
        return json(res, 200, {
          sessionId: "fixture-session",
          status: "completed",
          profile,
        });
      }
    }
    return json(res, 404, { error: "Not found" });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    guard(port, real);
  } catch (error) {
    server.close();
    throw error;
  }

  return {
    port,
    token,
    state,
    add(item) {
      state.items.push(item);
      publish("queue", { id: item.actionId, decision: "queued" });
      return item;
    },
    // A run moves: "running" starts a new one, "done" or "failed" ends the oldest running one.
    run(next) {
      let run;
      if (next === "running") {
        counter += 1;
        run = {
          runId: `fixture-run-${counter}`,
          label: `fixture run ${counter}`,
          profile: "fixture",
          state: "running",
        };
        state.runs.push(run);
      } else {
        run = state.runs.find((r) => r.state === "running");
        if (!run) return null;
        run.state = next;
      }
      publish("run", {
        runId: run.runId,
        state: run.state,
        source: "fixture",
        profile: run.profile,
      });
      return run;
    },
    async close() {
      for (const res of streams) res.end();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
