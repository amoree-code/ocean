import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  composioConnected,
  composioLink,
  missedCalls,
  missesFile,
  readMisses,
  recordMisses,
  suggestionsFrom,
} from "@ocean/connect/connectors/connector-misses.js";
import { createEventHub } from "@ocean/services/api/events.js";
import { createApiServer } from "@ocean/services/api/server.js";
import { aiToolsRoutes } from "../dist/interfaces/cli/api/ai-tools-routes.js";

// T-351: failed connector calls, the suggestion they raise and the sign-in link. Composio is a
// stand-in everywhere: no account is read or linked.

const error = (toolkit) =>
  JSON.stringify({
    successful: false,
    error: `No active connection found for toolkit "${toolkit}". Run \`composio link ${toolkit}\`, then retry.`,
    slug: "ToolRouterV2_NoActiveConnection",
  });

const use = (id, name, input) =>
  JSON.stringify({
    message: { content: [{ type: "tool_use", id, name, input }] },
  });
const done = (id, content) =>
  JSON.stringify({
    message: {
      content: [{ type: "tool_result", tool_use_id: id, content }],
    },
  });

const transcript = [
  use("a", "Bash", { command: "composio execute METAADS_LIST -d '{}'" }),
  done("a", error("metaads")),
  use("b", "Bash", { command: "cd x && composio execute HUBSPOT_LIST" }),
  done("b", [{ type: "text", text: error("hubspot") }]),
  // Quoting the error is not a call.
  use("c", "Bash", { command: "grep -r composio notes.md" }),
  done("c", error("slack")),
  use("d", "Read", { file_path: "/log" }),
  done("d", error("gmail")),
  // Codex.
  JSON.stringify({
    payload: {
      type: "function_call",
      call_id: "e",
      name: "shell",
      arguments: JSON.stringify({
        command: ["bash", "-lc", "composio execute METAADS_LIST"],
      }),
    },
  }),
  JSON.stringify({
    payload: {
      type: "function_call_output",
      call_id: "e",
      output: error("metaads"),
    },
  }),
  // The MCP executor words it differently.
  use("f", "mcp__x__COMPOSIO_MULTI_EXECUTE_TOOL", { tools: [] }),
  done("f", [
    {
      type: "text",
      text: JSON.stringify({
        error:
          "No active connection found for toolkit(s) 'pipedrive' in this session.",
      }),
    },
  ]),
  "not json",
];

async function home() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ocean-misses-"));
  process.env.OCEAN_ROOT = path.join(dir, "ocean");
  const file = path.join(dir, "transcript.jsonl");
  await writeFile(file, `${transcript.join("\n")}\n`);
  return file;
}

test("connector misses: only a Composio call's own not-connected answer counts", () => {
  assert.deepEqual(
    missedCalls(transcript).map((miss) => `${miss.call}:${miss.toolkit}`),
    ["a:metaads", "b:hubspot", "e:metaads", "f:pipedrive"],
  );
});

test("connector misses: each call is kept once, without its content", async () => {
  const file = await home();
  const profile = async () => "marketing-ads";
  assert.equal(await recordMisses(file, profile), 4);
  assert.equal(await recordMisses(file, profile), 0, "a second run adds none");
  assert.doesNotMatch(await readFile(missesFile(), "utf8"), /composio|execute/);
  const [first, second] = suggestionsFrom(await readMisses());
  assert.equal(first.toolkit, "metaads");
  assert.equal(first.count, 2);
  assert.deepEqual(first.profiles, ["marketing-ads"]);
  assert.equal(second.toolkit, "hubspot");
  const later = Date.now() + 31 * 24 * 60 * 60 * 1000;
  assert.deepEqual(await readMisses(later), [], "old ones drop out");
});

test("connector misses: connected, not connected, and unknown stay apart", async () => {
  const items = (list) => async () => JSON.stringify({ items: list });
  assert.equal(
    await composioConnected("x", items([{ status: "ACTIVE" }])),
    true,
  );
  assert.equal(
    await composioConnected("x", items([{ status: "EXPIRED" }])),
    false,
  );
  assert.equal(
    await composioConnected("x", async () => "log in first"),
    undefined,
  );
  assert.equal(
    await composioConnected("x", async () => {
      throw new Error("not installed");
    }),
    undefined,
  );
  await assert.rejects(composioLink("--help", items([])), /Invalid/);
});

test("connector misses: the app is suggested until connected, and only it can be linked", async () => {
  await recordMisses(await home(), async () => "marketing-ads");
  const ran = [];
  const composio = async (args) => {
    ran.push(args.join(" "));
    if (args.includes("--list"))
      return JSON.stringify({
        items: args[1] === "hubspot" ? [{ status: "ACTIVE" }] : [],
      });
    return '{"redirect_url":"https://connect.example/abc"}';
  };
  const server = createApiServer({
    events: createEventHub(),
    tokens: "t",
    limits: { read: 100, act: 100 },
    routes: aiToolsRoutes({ composio }),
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
  try {
    const { suggestions } = (await call("/connectors")).body;
    assert.deepEqual(
      suggestions.map((item) => item.toolkit),
      ["metaads", "pipedrive"],
    );
    assert.equal(
      (await call("/connectors/slack/link", { confirmed: true })).status,
      404,
    );
    assert.equal((await call("/connectors/metaads/link", {})).status, 428);
    assert.ok(!ran.includes("link metaads --no-wait"), "nothing started yet");
    const linked = await call("/connectors/metaads/link", { confirmed: true });
    assert.equal(linked.body.url, "https://connect.example/abc");
    assert.ok(ran.includes("link metaads --no-wait"));
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
