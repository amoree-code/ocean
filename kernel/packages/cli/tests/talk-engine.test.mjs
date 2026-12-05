import assert from "node:assert/strict";
import test from "node:test";

const { warmTalkEngine, firstAnswer } = await import(
  "../dist/infrastructure/providers/talk-engine.js"
);

// A Query stand-in: yields the given messages (a message that is a number waits that many ms),
// records close().
function fakeQuery(messages) {
  const q = (async function* () {
    for (const m of messages) {
      if (typeof m === "number") await new Promise((r) => setTimeout(r, m));
      else yield m;
    }
  })();
  q.closed = false;
  q.close = () => {
    q.closed = true;
  };
  return q;
}

const answer = (text) => ({
  type: "assistant",
  parent_tool_use_id: null,
  message: {
    content: [{ type: "text", text }],
    usage: { input_tokens: 10, output_tokens: 5 },
  },
});
const summary = { type: "system", subtype: "post_turn_summary" };
const result = {
  type: "result",
  subtype: "success",
  is_error: false,
  result: "late",
};

function fakeSdk({ claim, cold, prewarmFails = false }) {
  const calls = { query: 0, prewarm: 0, claims: [], closed: 0 };
  const sdk = {
    query: ({ options }) => {
      calls.query++;
      calls.coldOptions = options;
      return fakeQuery(cold());
    },
    prewarm: async ({ options }) => {
      calls.prewarm++;
      calls.prewarmOptions = options;
      if (prewarmFails) throw new Error("--await-claim unknown");
      const outcome = claim();
      return {
        claimed: outcome.refused
          ? Promise.reject(new Error(outcome.refused))
          : Promise.resolve({}),
        claim: ({ options }) => {
          calls.claims.push(options);
          return fakeQuery(outcome.messages);
        },
        close: () => {
          calls.closed++;
        },
      };
    },
  };
  return { sdk: async () => sdk, calls };
}

const turn = {
  prompt: "hi",
  cwd: "/tmp/talk",
  model: "haiku",
  timeoutMs: 2000,
};
const options = () => ({ systemPrompt: "talk", tools: [] });

test("talk engine: the first turn runs cold, then each turn claims the spare left by the last", async () => {
  const { sdk, calls } = fakeSdk({
    claim: () => ({ messages: [answer('{"say":"warm"}'), summary, result] }),
    cold: () => [answer('{"say":"cold"}'), summary, result],
  });
  const engine = warmTalkEngine({ options, sdk });
  const first = await engine.turn(turn);
  assert.deepEqual(first.ok && first.text, '{"say":"cold"}');
  assert.equal(calls.query, 1);
  assert.equal(calls.coldOptions.cwd, "/tmp/talk");
  assert.equal(calls.coldOptions.model, "haiku");
  assert.equal(calls.prewarm, 1, "a spare is parked after the turn");
  assert.equal(
    calls.prewarmOptions.cwd,
    undefined,
    "the spare never parks in the talk folder",
  );

  const second = await engine.turn(turn);
  assert.equal(second.ok && second.text, '{"say":"warm"}');
  assert.equal(second.usage.output_tokens, 5);
  assert.deepEqual(calls.claims, [{ cwd: "/tmp/talk", model: "haiku" }]);
  assert.equal(calls.query, 1, "the warm turn starts no process");
  assert.equal(calls.prewarm, 2);
  engine.close();
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.closed, 1, "closing drops the parked spare");
});

test("talk engine: a refused claim falls back to a cold run; an old CLI stops prewarming", async () => {
  const { sdk, calls } = fakeSdk({
    claim: () => ({
      refused: "cwd_not_found: missing",
      messages: [{ type: "result", is_error: true, result: "not_claimed" }],
    }),
    cold: () => [answer("cold")],
  });
  const engine = warmTalkEngine({ options, sdk });
  await engine.turn(turn);
  const refused = await engine.turn(turn);
  assert.equal(refused.ok && refused.text, "cold");
  assert.equal(calls.query, 2);
  engine.close();

  const old = fakeSdk({
    claim: () => ({}),
    cold: () => [answer("cold")],
    prewarmFails: true,
  });
  const plain = warmTalkEngine({ options, sdk: old.sdk });
  await plain.turn(turn);
  await new Promise((r) => setImmediate(r));
  await plain.turn(turn);
  await plain.turn(turn);
  assert.equal(old.calls.prewarm, 1, "no second try after prewarm is refused");
  assert.equal(old.calls.query, 3);
  plain.close();
});

test("talk engine: the spare is dropped after a quiet spell", async () => {
  const { sdk, calls } = fakeSdk({
    claim: () => ({ messages: [answer("warm")] }),
    cold: () => [answer("cold")],
  });
  const engine = warmTalkEngine({ options, sdk, idleMs: 20 });
  await engine.turn(turn);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(calls.closed, 1);
  const next = await engine.turn(turn);
  assert.equal(next.ok && next.text, "cold");
  engine.close();
});

test("talk engine: the answer is taken at the first assistant message and the process closed", async () => {
  const q = fakeQuery([answer("  hello  "), 5_000, result]);
  const started = Date.now();
  const got = await firstAnswer(q, Date.now() + 3000);
  assert.equal(got.ok && got.text, "hello");
  assert.ok(Date.now() - started < 1000, "does not wait for the turn summary");
  assert.equal(q.closed, true);

  const slow = fakeQuery([5_000, answer("late")]);
  assert.deepEqual(await firstAnswer(slow, Date.now() + 30), {
    ok: false,
    reason: "timeout",
  });
  assert.equal(slow.closed, true);

  const auth = fakeQuery([
    {
      type: "result",
      is_error: true,
      result: "Not logged in · Please run /login",
    },
  ]);
  assert.deepEqual(await firstAnswer(auth, Date.now() + 1000), {
    ok: false,
    reason: "auth",
  });

  const empty = fakeQuery([{ type: "result", is_error: false, result: " " }]);
  assert.deepEqual(await firstAnswer(empty, Date.now() + 1000), {
    ok: false,
    reason: "no-answer",
  });

  const tool = fakeQuery([
    { ...answer("sub"), parent_tool_use_id: "t1" },
    answer("main"),
  ]);
  const main = await firstAnswer(tool, Date.now() + 1000);
  assert.equal(main.ok && main.text, "main");
});

test("firstAnswer: passes the answer's text on as it streams, not a subagent's", async () => {
  const delta = (text, parent = null) => ({
    type: "stream_event",
    parent_tool_use_id: parent,
    event: { type: "content_block_delta", delta: { type: "text_delta", text } },
  });
  const q = fakeQuery([
    {
      type: "stream_event",
      parent_tool_use_id: null,
      event: { type: "message_start" },
    },
    delta('{"say": "Hi'),
    delta("nested", "toolu_1"),
    delta('."}'),
    answer('{"say": "Hi."}'),
    result,
  ]);
  const seen = [];
  const got = await firstAnswer(q, Date.now() + 1000, (d) => seen.push(d));
  assert.equal(got.ok, true);
  assert.equal(got.text, '{"say": "Hi."}');
  assert.deepEqual(seen, ['{"say": "Hi', '."}']);
});
