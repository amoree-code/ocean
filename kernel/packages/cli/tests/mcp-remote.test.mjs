import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { reindexBrain } from "@ocean/brain/brain-reindex.js";
import { redactKnownSecrets } from "@ocean/core/domain/redaction.js";
import { PROJECTS_DIR, STORE_DIR } from "@ocean/core/shared/paths.js";
import { workspaceReport } from "@ocean/services/health/workspace-doctor.js";
import {
  callLedgerFile,
  resetCallLedgerForTests,
} from "@ocean/services/integrations/mcp/call-ledger.js";
import { REMOTE_READ_TOOLS } from "@ocean/services/integrations/mcp/remote/remote-handler.js";
import { startRemoteServer } from "@ocean/services/integrations/mcp/remote/remote-http.js";
import {
  createRemoteToken,
  remoteTokensFile,
  revokeRemoteToken,
  writeRemoteConfig,
} from "@ocean/services/integrations/mcp/remote/remote-store.js";
import {
  buildActionRecord,
  decide,
} from "@ocean/work/runs/decision/decision.js";
import {
  recordDecision,
  resolveQueued,
} from "@ocean/work/runs/decision/ledger.js";
import { openSessionStore } from "@ocean/work/sessions/session-store.js";
import {
  defaultBrainIndexPort,
  defaultSessionStoreFactory,
  defaultWrapperManager,
} from "../dist/composition/runtime.js";

const ports = {
  brainIndex: defaultBrainIndexPort,
  sessionStoreFactory: defaultSessionStoreFactory,
  wrapperManager: defaultWrapperManager,
};
// Assembled at run time so the privacy scan does not read a key shape in the source.
const FAKE_KEY = ["sk", "ant", "fakefakefakefake0123456789"].join("-");
const HOME_FILE = `${os.homedir()}/private/notes.txt`;
const CANARY = "remote-canary-question-text";

// A temporary workspace with two records, one holding a key shape and a home path, an index,
// a running remote server and a read and a propose token. No provider is ever called.
async function withRemote(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-remote-"));
  const previous = process.env.OCEAN_ROOT;
  process.env.OCEAN_ROOT = root;
  resetCallLedgerForTests();
  await mkdir(path.join(root, STORE_DIR.memory), { recursive: true });
  await mkdir(path.join(root, STORE_DIR.knowledge), { recursive: true });
  const records = {
    "plain.md":
      "---\nid: rec-plain\ntitle: Plain\nscope: global\n---\n\n# Plain\n\nzebrafood is the safe word.\n",
    "leaky.md": `---\nid: rec-leaky\ntitle: Leaky\nscope: global\n---\n\n# Leaky\n\nzebrafood key ${FAKE_KEY} and file ${HOME_FILE} end.\n`,
  };
  for (const [name, text] of Object.entries(records))
    await writeFile(path.join(root, STORE_DIR.memory, name), text);
  await reindexBrain({ root, indexPort: defaultBrainIndexPort });
  const server = await startRemoteServer({ ports, port: 0 });
  const url = `http://127.0.0.1:${server.port}/mcp`;
  const read = await createRemoteToken({ name: "phone", scope: "read" });
  const propose = await createRemoteToken({ name: "writer", scope: "propose" });
  const rpc = (token, method, params, init = {}) =>
    fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      ...init,
    });
  const call = async (token, name, args) =>
    (await rpc(token, "tools/call", { name, arguments: args })).json();
  try {
    await run({
      root,
      url,
      server,
      read: read.token,
      propose: propose.token,
      rpc,
      call,
    });
  } finally {
    await server.close();
    if (previous === undefined) delete process.env.OCEAN_ROOT;
    else process.env.OCEAN_ROOT = previous;
    await rm(root, { recursive: true, force: true });
  }
}

const on = () => writeRemoteConfig({ enabled: true });

test("it is off by default: a valid token still gets 503", async () => {
  await withRemote(async ({ read, rpc }) => {
    const res = await rpc(read, "ping");
    assert.equal(res.status, 503);
  });
});

test("it never listens beyond loopback", async () => {
  await assert.rejects(
    startRemoteServer({ ports, port: 0, host: "0.0.0.0" }),
    /loopback only/,
  );
});

test("no token, a wrong token, a revoked token and an expired token are all 401", async () => {
  await withRemote(async ({ read, rpc }) => {
    await on();
    assert.equal((await rpc(undefined, "ping")).status, 401);
    assert.equal(
      (await rpc("ocr_not-a-real-token-at-all-0000", "ping")).status,
      401,
    );
    assert.equal((await rpc(read, "ping")).status, 200);
    const old = await createRemoteToken({
      name: "lapsed",
      scope: "read",
      days: 1,
      now: new Date(Date.now() - 3 * 86_400_000),
    });
    assert.equal((await rpc(old.token, "ping")).status, 401);
    await revokeRemoteToken("phone");
    assert.equal((await rpc(read, "ping")).status, 401);
  });
});

test("a guessing run is answered 429 but never locks out a valid token", async () => {
  await withRemote(async ({ read, rpc }) => {
    await on();
    const guess = "ocr_guessed-token-value-0123456789";
    for (let i = 0; i < 30; i += 1)
      assert.equal((await rpc(guess, "ping")).status, 401);
    assert.equal((await rpc(guess, "ping")).status, 429);
    assert.equal((await rpc(undefined, "ping")).status, 429);
    assert.equal((await rpc(read, "ping")).status, 200);
  });
});

test("the kill switch takes effect on the next request, with no restart", async () => {
  await withRemote(async ({ read, rpc }) => {
    await on();
    assert.equal((await rpc(read, "ping")).status, 200);
    await writeRemoteConfig({ enabled: false });
    assert.equal((await rpc(read, "ping")).status, 503);
    await on();
    assert.equal((await rpc(read, "ping")).status, 200);
  });
});

test("a browser Origin, a GET, a query string, a batch and an oversized body are refused", async () => {
  await withRemote(async ({ read, url, rpc }) => {
    await on();
    const headers = {
      authorization: `Bearer ${read}`,
      "content-type": "application/json",
    };
    assert.equal(
      (
        await fetch(url, {
          method: "POST",
          headers: { ...headers, origin: "https://evil.example" },
          body: "{}",
        })
      ).status,
      403,
    );
    assert.equal((await fetch(url, { headers })).status, 405);
    assert.equal(
      (
        await fetch(`${url}?token=${read}`, {
          method: "POST",
          headers,
          body: "{}",
        })
      ).status,
      400,
    );
    assert.equal(
      (await fetch(url, { method: "POST", headers, body: "[]" })).status,
      400,
    );
    assert.equal(
      (await fetch(url, { method: "POST", headers, body: "{" })).status,
      400,
    );
    assert.equal(
      (
        await fetch(url.replace("/mcp", "/other"), {
          method: "POST",
          headers,
          body: "{}",
        })
      ).status,
      404,
    );
    const big = await fetch(url, {
      method: "POST",
      headers,
      body: "x".repeat(300_000),
    });
    assert.equal(big.status, 413);
    assert.equal((await rpc(read, "ping")).status, 200);
  });
});

test("tools/list shows exactly the read tools to a read token, plus memory_propose to a propose token, with no cwd", async () => {
  await withRemote(async ({ read, propose, rpc }) => {
    await on();
    const readList = (await (await rpc(read, "tools/list")).json()).result
      .tools;
    assert.deepEqual(
      readList.map((tool) => tool.name).sort(),
      [...REMOTE_READ_TOOLS].sort(),
    );
    const proposeList = (await (await rpc(propose, "tools/list")).json()).result
      .tools;
    const proposeTool = proposeList.find(
      (tool) => tool.name === "memory_propose",
    );
    assert.ok(proposeTool);
    assert.deepEqual(Object.keys(proposeTool.inputSchema.properties).sort(), [
      "content",
      "contradicts",
      "reason",
    ]);
    for (const tool of proposeList)
      assert.equal(
        "cwd" in (tool.inputSchema.properties ?? {}),
        false,
        tool.name,
      );
    for (const name of [
      "memory_write",
      "memory_delete",
      "memory_restore",
      "ocean_call",
      "ocean_tools",
      "people_lookup",
      "ocean_status",
      "ocean_doctor",
      "ocean_session_get",
      "ocean_handoff_create",
    ])
      assert.equal(
        proposeList.some((tool) => tool.name === name),
        false,
        name,
      );
  });
});

test("a tool outside the scope is refused before it runs, and logged as unknown", async () => {
  await withRemote(async ({ read, propose, call }) => {
    await on();
    for (const [token, name] of [
      [read, "memory_propose"],
      [propose, "memory_write"],
      [propose, "ocean_call"],
      [propose, "people_lookup"],
    ]) {
      const reply = await call(token, name, {
        content: "x",
        name: "ocean_ping",
      });
      assert.equal(reply.error?.message, "Unknown MCP tool", name);
    }
  });
});

test("brain_search and brain_read answer from the workspace, redacting key shapes and home paths", async () => {
  await withRemote(async ({ read, call }) => {
    await on();
    const hits = await call(read, "brain_search", {
      query: "zebrafood",
      cwd: "/etc",
    });
    assert.ok(hits.result.structuredContent.results.length >= 2);
    const files = hits.result.structuredContent.results.map((hit) => hit.file);
    assert.ok(
      files.every((file) => /\.md$/.test(file)),
      files.join(),
    );
    assert.ok(hits.result.content.length >= 1);
    const leaky = hits.result.structuredContent.results.find(
      (hit) => hit.id === "rec-leaky",
    );
    const record = await call(read, "brain_read", { id: leaky.id });
    const text = JSON.stringify(record);
    assert.equal(text.includes(FAKE_KEY), false);
    assert.equal(text.includes(os.homedir()), false);
    assert.ok(text.includes("[REDACTED]"));
    assert.ok(text.includes("[PRIVATE_PATH]"));
    // The authority line rides on the first memory result only.
    assert.equal(record.result.content.length, 1);
    // An error message is redacted too.
    const missing = await call(read, "brain_read", { id: `${FAKE_KEY}-nope` });
    assert.equal(JSON.stringify(missing).includes(FAKE_KEY), false);
  });
});

test("ocean_tasks_list from a remote caller spans every project, whatever cwd it sends", async () => {
  await withRemote(async ({ root, read, call }) => {
    await on();
    for (const [project, id] of [
      ["ocean", "T-001"],
      ["shop", "T-101"],
    ]) {
      const dir = path.join(root, PROJECTS_DIR, project, "tasks", id);
      await mkdir(dir, { recursive: true });
      await writeFile(
        path.join(dir, "task.md"),
        `---\nid: ${id}\ntitle: ${project} ${id}\nstate: active\n---\n`,
      );
    }
    const reply = await call(read, "ocean_tasks_list", {
      state: "active",
      cwd: path.join(root, PROJECTS_DIR, "ocean"),
    });
    const ids = reply.result.structuredContent.tasks
      .map((task) => task.id)
      .sort();
    assert.deepEqual(ids, ["T-001", "T-101"]);
  });
});

// T-341 phase 10, option A: a phone can see what waits for approval, never decide it.
async function seedQueue(root, items) {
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
    for (const over of items)
      recordDecision(
        store,
        "s1",
        decide(
          buildActionRecord({
            profile: "helper",
            op: "task.update",
            target: path.join(root, "t.md"),
            confidence: "high",
            ...over,
          }),
        ),
      );
    return store;
  } catch (error) {
    store.close();
    throw error;
  }
}

test("ocean_queue_list is read-only: both scopes list it, and no approve or reject tool is offered", async () => {
  await withRemote(async ({ read, propose, rpc }) => {
    await on();
    for (const token of [read, propose]) {
      const names = (
        await (await rpc(token, "tools/list")).json()
      ).result.tools.map((tool) => tool.name);
      assert.ok(names.includes("ocean_queue_list"));
      assert.equal(
        names.some((name) => /approve|reject|decide|resolve/i.test(name)),
        false,
      );
    }
  });
});

test("ocean_queue_list answers an empty queue before any ledger exists", async () => {
  await withRemote(async ({ read, call }) => {
    await on();
    const reply = await call(read, "ocean_queue_list", {});
    assert.deepEqual(reply.result.structuredContent, {
      total: 0,
      shown: 0,
      items: [],
    });
  });
});

test("ocean_queue_list shows only what waits, trimmed, redacted, limited, and writes nothing", async () => {
  await withRemote(async ({ root, read, propose, call }) => {
    await on();
    const store = await seedQueue(root, [
      { id: "auto-1" },
      { id: "q-1", money: true, identifier: "T-1", projectId: "ocean" },
      {
        id: "q-2",
        newRecipient: true,
        target: `${"x".repeat(300)} ${FAKE_KEY}`,
      },
      { id: "q-3", money: true },
    ]);
    resolveQueued(store, "q-3", "rejected", "owner");
    const before = store.listEventsByType([
      "decision_queued",
      "decision_resolved",
      "decision_auto",
    ]).length;
    store.close();

    const reply = await call(read, "ocean_queue_list", {});
    const body = reply.result.structuredContent;
    assert.equal(body.total, 2);
    assert.deepEqual(
      body.items.map((item) => item.id),
      ["q-1", "q-2"],
    );
    assert.deepEqual(body.items[0].reasons, ["money"]);
    assert.deepEqual(Object.keys(body.items[0]).sort(), [
      "confidence",
      "id",
      "op",
      "profile",
      "queuedAt",
      "reasons",
      "target",
    ]);
    const text = JSON.stringify(reply);
    assert.equal(text.includes(FAKE_KEY), false);
    assert.ok(body.items[1].target.length <= 160);
    assert.equal(body.items[1].target.includes("\n"), false);

    const limited = await call(propose, "ocean_queue_list", { limit: 1 });
    assert.equal(limited.result.structuredContent.total, 2);
    assert.equal(limited.result.structuredContent.shown, 1);
    const huge = await call(read, "ocean_queue_list", { limit: 9999 });
    assert.equal(huge.result.structuredContent.shown, 2);

    const after = await openSessionStore();
    try {
      assert.equal(
        after.listEventsByType([
          "decision_queued",
          "decision_resolved",
          "decision_auto",
        ]).length,
        before,
      );
    } finally {
      after.close();
    }
  });
});

test("redactKnownSecrets keeps long record paths and redacts shapes and the home path", () => {
  const recordPath =
    "05-knowledge/lessons/only-an-uploaded-skill-reaches-chat-cowork-and.md";
  assert.equal(redactKnownSecrets(recordPath), recordPath);
  assert.equal(redactKnownSecrets(`a ${FAKE_KEY} b`), "a [REDACTED] b");
  assert.equal(redactKnownSecrets(`at ${HOME_FILE} x`), "at [PRIVATE_PATH] x");
});

test("memory_propose only queues a candidate: project, kind, target and name are refused", async () => {
  await withRemote(async ({ root, propose, call }) => {
    await on();
    for (const extra of [
      { project: "ocean", kind: "fact", name: "x" },
      { target: "02-personal/notes/x.md" },
    ]) {
      const reply = await call(propose, "memory_propose", {
        content: "a fact",
        origin: "imported",
        ...extra,
      });
      assert.equal(reply.error?.data?.code, "INVALID");
    }
    const ok = await call(propose, "memory_propose", {
      content: "The owner prefers tea.",
      origin: "imported",
      reason: "said so",
    });
    assert.ok(ok.result, JSON.stringify(ok));
    const candidates = path.join(root, "00-inbox", "candidates");
    const days = await readdir(candidates);
    const files = await readdir(path.join(candidates, days[0]));
    const text = await readFile(
      path.join(candidates, days[0], files[0]),
      "utf8",
    );
    assert.match(text, /origin: inferred/);
    assert.match(text, /remote\/writer/);
  });
});

test("the call log holds only {ts, client, tool, ok, version}, never what was asked or answered", async () => {
  await withRemote(async ({ read, call, rpc }) => {
    await on();
    await call(read, "brain_search", { query: CANARY });
    await rpc("ocr_wrong-token-for-the-log-0000", "ping");
    const lines = (await readFile(callLedgerFile(), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.ok(
      lines.some(
        (line) =>
          line.client === "remote/phone" &&
          line.tool === "brain_search" &&
          line.ok,
      ),
    );
    assert.ok(
      lines.some(
        (line) =>
          line.client === "remote/unauthenticated" &&
          line.tool === "auth" &&
          !line.ok,
      ),
    );
    for (const line of lines) {
      assert.ok(["ts", "client", "tool", "ok"].every((key) => key in line));
      assert.ok(
        Object.keys(line).every((key) =>
          ["ts", "client", "tool", "ok", "version"].includes(key),
        ),
      );
    }
    const raw = await readFile(callLedgerFile(), "utf8");
    assert.equal(raw.includes(CANARY), false);
    assert.equal(raw.includes("zebrafood"), false);
  });
});

test("tokens are stored as hashes in an owner-only file, never in plaintext", async () => {
  await withRemote(async ({ read }) => {
    const file = remoteTokensFile();
    const text = await readFile(file, "utf8");
    assert.equal(text.includes(read), false);
    assert.equal(text.includes(read.slice(4)), false);
    assert.match(text, /"hash": "[0-9a-f]{64}"/);
    if (process.platform !== "win32")
      assert.equal((await stat(file)).mode & 0o777, 0o600);
  });
  await assert.rejects(
    createRemoteToken({ name: "Bad Name", scope: "read" }),
    /Token name/,
  );
});

test("the doctor warns when remote is on, flags an expired token, and fails on a world-readable token file", async () => {
  await withRemote(async () => {
    assert.equal(
      (await workspaceReport(defaultWrapperManager)).findings.some((f) =>
        f.code.startsWith("REMOTE_"),
      ),
      false,
    );
    await on();
    await createRemoteToken({
      name: "lapsed",
      scope: "read",
      days: 1,
      now: new Date(Date.now() - 3 * 86_400_000),
    });
    const codes = (await workspaceReport(defaultWrapperManager)).findings.map(
      (f) => f.code,
    );
    assert.ok(codes.includes("REMOTE_MCP_ON"));
    assert.ok(codes.includes("REMOTE_TOKEN_EXPIRED"));
    if (process.platform !== "win32") {
      await chmod(remoteTokensFile(), 0o644);
      const findings = (await workspaceReport(defaultWrapperManager)).findings;
      assert.equal(
        findings.find((f) => f.code === "REMOTE_FILE_PERMISSIONS")?.severity,
        "FAIL",
      );
    }
  });
});

test("ocean mcp remote: off by default, a token is shown once, off --revoke-all removes it", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-remote-cli-"));
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [
        path.join(import.meta.dirname, "..", "dist", "main.js"),
        "mcp",
        "remote",
        ...args,
      ],
      {
        env: { ...process.env, OCEAN_ROOT: root },
        encoding: "utf8",
      },
    );
  try {
    assert.equal(JSON.parse(run("status", "--json").stdout).enabled, false);
    const created = run("token", "create", "--name", "phone");
    assert.equal(created.status, 0, created.stderr);
    const token = /ocr_[\w-]{20,}/.exec(created.stdout)?.[0];
    assert.ok(token);
    assert.equal(run("token", "list").stdout.includes(token), false);
    assert.equal(run("status", "--json").stdout.includes(token), false);
    assert.match(run("on").stdout, /ON/);
    assert.equal(JSON.parse(run("status", "--json").stdout).enabled, true);
    assert.match(run("off", "--revoke-all").stdout, /1 token/);
    const after = JSON.parse(run("status", "--json").stdout);
    assert.equal(after.enabled, false);
    assert.deepEqual(after.tokens, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
