import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEventHub } from "@ocean/services/api/events.js";
import { talkCompleter } from "../dist/infrastructure/providers/talk-completer.js";
import {
  describeTalkProviders,
  providerAvailable,
  readTalkChoice,
  talkChoicePath,
  validModel,
  writeTalkChoice,
} from "../dist/infrastructure/providers/talk-provider.js";
import { apiRoutes } from "../dist/interfaces/cli/api/routes.js";

// T-348 S1: which provider answers a spoken turn.
async function sandbox() {
  process.env.OCEAN_ROOT = await mkdtemp(path.join(os.tmpdir(), "ocean-talk-"));
}

const done = (events) => ({ exitCode: 0, events, stderr: "" });
const ANSWER = '{"say":"Hello. Fine.","action":null,"risky":false}';

test("talk provider: the default is claude, a choice round-trips, a bad file falls back", async () => {
  await sandbox();
  assert.deepEqual(await readTalkChoice(), { provider: "claude" });
  await writeTalkChoice({ provider: "deepseek", model: "deepseek-chat" });
  assert.deepEqual(await readTalkChoice(), {
    provider: "deepseek",
    model: "deepseek-chat",
  });
  const { writeFile } = await import("node:fs/promises");
  await writeFile(talkChoicePath(), '{"provider":"evil","model":"x"}');
  assert.deepEqual(await readTalkChoice(), { provider: "claude" });
  await writeFile(talkChoicePath(), "not json");
  assert.deepEqual(await readTalkChoice(), { provider: "claude" });
  assert.equal(validModel("vendor/model:free"), true);
  assert.equal(validModel("bad name; rm"), false);
});

test("talk provider: an API provider is available only with its key, and the key is never listed", async () => {
  await sandbox();
  assert.equal(providerAvailable("deepseek", {}), false);
  assert.equal(providerAvailable("deepseek", { DEEPSEEK_API_KEY: " " }), false);
  assert.equal(
    providerAvailable("deepseek", { DEEPSEEK_API_KEY: "sk-secret" }),
    true,
  );
  const listing = await describeTalkProviders({
    OPENROUTER_API_KEY: "sk-secret",
  });
  const text = JSON.stringify(listing);
  assert.equal(text.includes("sk-secret"), false);
  const openrouter = listing.providers.find((p) => p.id === "openrouter");
  assert.equal(openrouter.available, true);
  assert.equal(openrouter.needs, "OPENROUTER_API_KEY");
  assert.equal(listing.providers.filter((p) => p.selected).length, 1);
});

test("talk provider: deepseek and openrouter answer through the completion transport", async () => {
  const calls = [];
  const runCompletion = async (request) => {
    calls.push(request);
    return done([{ type: "text", data: ANSWER }]);
  };
  const sentences = [];
  let choice = { provider: "deepseek" };
  const talk = talkCompleter(undefined, {
    choice: async () => choice,
    runCompletion,
  });
  const reply = await talk({
    text: "hi",
    history: [],
    onSay: (s) => sentences.push(s),
  });
  assert.equal(reply.ok, true);
  assert.equal(reply.say, "Hello. Fine.");
  assert.deepEqual(sentences, ["Hello.", "Fine."]);
  assert.equal(calls[0].provider, "deepseek");
  assert.equal(calls[0].model, "deepseek-chat");
  assert.match(calls[0].prompt, /You are Ocean/);
  assert.match(calls[0].prompt, /Owner: hi/);

  // OpenRouter has no default model: without one the turn is refused, with one it runs.
  choice = { provider: "openrouter" };
  assert.deepEqual(await talk({ text: "hi", history: [] }), {
    ok: false,
    reason: "unavailable",
  });
  choice = { provider: "openrouter", model: "vendor/model" };
  assert.equal((await talk({ text: "hi", history: [] })).ok, true);
  assert.equal(calls.at(-1).model, "vendor/model");
});

test("talk provider: codex runs bare and read-only, and a failed call says why", async () => {
  await sandbox();
  const calls = [];
  const runProvider = async (request) => {
    calls.push(request);
    return calls.length === 1
      ? done([{ type: "text", data: ANSWER }])
      : { exitCode: 124, events: [], stderr: "" };
  };
  const talk = talkCompleter(undefined, {
    choice: async () => ({ provider: "codex" }),
    runProvider,
  });
  assert.equal((await talk({ text: "hi", history: [] })).ok, true);
  assert.equal(calls[0].provider, "codex");
  assert.equal(calls[0].readOnly, true);
  assert.ok(calls[0].bare.systemPrompt);
  assert.equal("model" in calls[0], false);
  assert.deepEqual(await talk({ text: "hi", history: [] }), {
    ok: false,
    reason: "timeout",
  });
});

test("talk provider routes: list, choose (only an available one), and test", async () => {
  await sandbox();
  const events = createEventHub();
  const fake = async () => ({
    ok: true,
    say: "ok",
    action: null,
    risky: false,
  });
  const routes = apiRoutes({
    events,
    talk: fake,
    workDigest: async () => null,
  });
  const route = (method, p) =>
    routes.find((r) => r.method === method && r.path === p);
  const call = (method, p, body) =>
    route(method, p).handler({ body, caller: "t" });

  assert.equal(route("GET", "/talk/providers").scope, "read");
  assert.equal(route("POST", "/talk/provider").scope, "act");
  assert.equal(route("POST", "/talk/provider/test").scope, "act");

  const listed = await call("GET", "/talk/providers");
  assert.equal(listed.status, 200);
  assert.equal(listed.body.selected.provider, "claude");

  assert.equal(
    (await call("POST", "/talk/provider", { provider: "nope" })).status,
    400,
  );
  assert.equal(
    (await call("POST", "/talk/provider", { provider: "claude", model: "a b" }))
      .status,
    400,
  );
  delete process.env.DEEPSEEK_API_KEY;
  assert.equal(
    (await call("POST", "/talk/provider", { provider: "deepseek" })).status,
    409,
  );
  assert.deepEqual(await readTalkChoice(), { provider: "claude" });

  process.env.DEEPSEEK_API_KEY = "sk-test";
  try {
    const chosen = await call("POST", "/talk/provider", {
      provider: "deepseek",
    });
    assert.equal(chosen.status, 200);
    assert.equal(chosen.body.selected.provider, "deepseek");
    assert.deepEqual(await readTalkChoice(), { provider: "deepseek" });
    assert.equal(
      (await readFile(talkChoicePath(), "utf8")).includes("sk-test"),
      false,
    );
  } finally {
    delete process.env.DEEPSEEK_API_KEY;
  }

  const tested = await call("POST", "/talk/provider/test");
  assert.equal(tested.status, 200);
  assert.equal(tested.body.ok, true);
  assert.equal(typeof tested.body.ms, "number");
  delete process.env.OCEAN_ROOT;
});
