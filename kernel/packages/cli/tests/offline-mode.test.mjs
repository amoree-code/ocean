import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  isLocalUrl,
  isOffline,
  OFFLINE_SETTING,
  sharedSettingsPath,
} from "@ocean/core/shared/offline.js";
import { buildBrief } from "@ocean/services/day/brief.js";
import { createChatTransport } from "../dist/infrastructure/providers/openai-compatible.js";
import { SHARED_SETTINGS } from "../dist/infrastructure/settings/shared-settings.js";

// T-341 phase 10: offline mode. One setting, `network.offline`, read by the service.

async function freshRoot() {
  process.env.OCEAN_ROOT = await mkdtemp(
    path.join(os.tmpdir(), "ocean-offline-"),
  );
  delete process.env.OCEAN_OFFLINE;
}

async function setOffline(value) {
  const file = sharedSettingsPath();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(
    file,
    JSON.stringify({ rev: 1, values: { [OFFLINE_SETTING]: value } }),
  );
}

test("offline is off by default and follows the shared setting", async () => {
  await freshRoot();
  assert.equal(await isOffline(), false);
  await setOffline(true);
  assert.equal(await isOffline(), true);
  await setOffline(false);
  assert.equal(await isOffline(), false);
  await setOffline("yes"); // only a real boolean counts
  assert.equal(await isOffline(), false);
});

test("OCEAN_OFFLINE forces it on for one process", async () => {
  await freshRoot();
  assert.equal(await isOffline({ OCEAN_OFFLINE: "1" }), true);
  assert.equal(await isOffline({ OCEAN_OFFLINE: "true" }), true);
  assert.equal(await isOffline({ OCEAN_OFFLINE: "0" }), false);
  assert.equal(await isOffline({}), false);
});

test("a local address is told from a remote one", () => {
  assert.equal(isLocalUrl("http://localhost:11434/v1"), true);
  assert.equal(isLocalUrl("http://127.0.0.1:8080/x"), true);
  assert.equal(isLocalUrl("http://[::1]:8080/x"), true);
  assert.equal(isLocalUrl("https://api.deepseek.com/chat"), false);
  assert.equal(isLocalUrl("https://localhost.evil.example/"), false);
  assert.equal(isLocalUrl("not a url"), false);
});

test("the service accepts the setting and only a boolean", () => {
  assert.equal(SHARED_SETTINGS[OFFLINE_SETTING](true), true);
  assert.equal(SHARED_SETTINGS[OFFLINE_SETTING]("true"), false);
});

test("offline refuses a remote model before any request, and a local one still answers", async () => {
  await freshRoot();
  await setOffline(true);
  const calls = [];
  const fetch = async (url) => {
    calls.push(String(url));
    return new Response(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: "hi" } }],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const request = {
    provider: "deepseek",
    model: "m",
    messages: [{ role: "user", content: "go" }],
    tools: [],
    signal: new AbortController().signal,
  };
  const remote = createChatTransport({
    fetch,
    env: { DEEPSEEK_API_KEY: "k" },
  });
  await assert.rejects(remote(request), /Offline mode is on/);
  assert.deepEqual(calls, []);

  const local = createChatTransport({
    fetch,
    endpoints: {
      deepseek: "http://127.0.0.1:9/v1/chat",
      openrouter: "http://127.0.0.1:9/v1/chat",
    },
    env: { DEEPSEEK_API_KEY: "k" },
  });
  const reply = await local(request);
  assert.equal(reply.message.content, "hi");
  assert.equal(calls.length, 1);

  await setOffline(false);
  await remote(request);
  assert.equal(calls.length, 2);
});

test("offline makes the brief request no feed", async () => {
  await freshRoot();
  await setOffline(true);
  const interests = path.join(
    process.env.OCEAN_ROOT,
    "02-personal",
    "interests",
  );
  await mkdir(interests, { recursive: true });
  await writeFile(
    path.join(interests, "news.md"),
    '---\ntype: interest\npriority: high\nsources: ["https://example.invalid/feed.xml"]\n---\nNews\n',
  );
  const realFetch = globalThis.fetch;
  let requested = 0;
  globalThis.fetch = async () => {
    requested += 1;
    throw new Error("must not be called");
  };
  try {
    const result = await buildBrief({ date: "2026-12-19" });
    assert.equal(requested, 0);
    assert.deepEqual(result.items, []);
  } finally {
    globalThis.fetch = realFetch;
  }
});
