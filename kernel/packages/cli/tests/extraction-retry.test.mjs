import assert from "node:assert/strict";
import test from "node:test";
import {
  BACKOFF_MS,
  bumpRetry,
  MAX_FAILURES,
  retryGate,
} from "@ocean/brain/memory/extraction-retry.js";
import {
  failureReason,
  sessionFactsCompleter,
  tokenUsage,
} from "../dist/infrastructure/providers/session-facts-completer.js";

// Failure handling for session fact capture: limits on retries, and a reason for each failure.

const T0 = Date.parse("2026-01-01T00:00:00.000Z");

test("a failing stretch waits one hour, six hours, a day, then is parked; a new message resets it", () => {
  let retry;
  const waits = [];
  for (let n = 0; n < MAX_FAILURES; n++) {
    retry = bumpRetry(retry, "k1", "bad-answer", T0);
    waits.push(Date.parse(retry.nextAt) - T0);
  }
  assert.deepEqual(waits, BACKOFF_MS);
  assert.equal(retry.failures, MAX_FAILURES);
  assert.equal(retryGate(retry, "k1", T0 + 365 * 24 * 3_600_000), "parked");
  assert.equal(
    retryGate(retry, "k2", T0),
    "go",
    "a newer message starts again",
  );
  assert.equal(bumpRetry(retry, "k2", "exit", T0).failures, 1);
});

test("a try is allowed only once its wait has passed", () => {
  const retry = bumpRetry(undefined, "k1", "timeout", T0);
  assert.equal(retryGate(retry, "k1", T0 + 59 * 60_000), "wait");
  assert.equal(retryGate(retry, "k1", T0 + 60 * 60_000), "go");
  assert.equal(retryGate(undefined, "k1", T0), "go");
});

test("a failed call is told apart: sign-in, timeout, exit, no answer", () => {
  const login = [{ type: "text", data: "Not logged in · Please run /login" }];
  assert.equal(failureReason(1, login), "auth");
  assert.equal(failureReason(0, login), "auth");
  assert.equal(failureReason(124, []), "timeout");
  assert.equal(failureReason(1, [], "boom"), "exit");
  assert.equal(failureReason(0, []), "no-answer");
});

test("the call names its user and records why it failed", async () => {
  let seen;
  const complete = sessionFactsCompleter("claude", async (request) => {
    seen = request;
    return {
      exitCode: 1,
      events: [{ type: "text", data: "Not logged in · Please run /login" }],
      stderr: "",
    };
  });
  if (!complete) return; // no claude on this machine: nothing to run
  assert.equal(await complete("x"), null);
  assert.equal(complete.lastFailure, "auth");
  assert.ok(seen.env.USER && seen.env.LOGNAME && seen.env.HOME);
  assert.equal(seen.env.OCEAN_FACTS_CALL, "1");

  // A plain sign-in notice with a zero exit is a failure too, never an answer.
  const notice = sessionFactsCompleter("claude", async () => ({
    exitCode: 0,
    events: [
      {
        type: "json",
        data: { type: "result", result: "Not logged in · Please run /login" },
      },
    ],
    stderr: "",
  }));
  assert.equal(await notice("x"), null);
  assert.equal(notice.lastFailure, "auth");

  // A real answer that mentions authentication is kept.
  const fine = sessionFactsCompleter("claude", async () => ({
    exitCode: 0,
    events: [
      {
        type: "json",
        data: {
          type: "result",
          result: '{"facts":[{"content":"authentication uses OAuth"}]}',
        },
      },
    ],
    stderr: "",
  }));
  assert.match(await fine("x"), /^\{"facts"/);
  assert.equal(fine.lastFailure, undefined);
});

test("the tokens a call reports are kept: Claude splits cache reads and writes, Codex counts cached inside input (T-340)", async () => {
  assert.deepEqual(
    tokenUsage([
      {
        type: "json",
        data: {
          type: "result",
          result: "{}",
          usage: {
            input_tokens: 3,
            output_tokens: 120,
            cache_read_input_tokens: 4000,
            cache_creation_input_tokens: 900,
          },
        },
      },
    ]),
    {
      input_tokens: 3,
      output_tokens: 120,
      cache_read_tokens: 4000,
      cache_write_tokens: 900,
    },
  );
  assert.deepEqual(
    tokenUsage([
      {
        type: "json",
        data: {
          type: "turn.completed",
          usage: {
            input_tokens: 5000,
            cached_input_tokens: 1000,
            output_tokens: 80,
          },
        },
      },
    ]),
    {
      input_tokens: 4000,
      output_tokens: 80,
      cache_read_tokens: 1000,
      cache_write_tokens: 0,
    },
  );
  assert.equal(tokenUsage([{ type: "text", data: "no usage" }]), null);
  const complete = sessionFactsCompleter("claude", async () => ({
    exitCode: 0,
    events: [
      {
        type: "json",
        data: {
          type: "result",
          result: '{"facts":[]}',
          usage: { input_tokens: 10, output_tokens: 20 },
        },
      },
    ],
    stderr: "",
  }));
  if (!complete) return; // no claude on this machine: nothing to run
  assert.equal(await complete("x"), '{"facts":[]}');
  assert.equal(complete.lastUsage.input_tokens, 10);
  assert.equal(complete.lastUsage.output_tokens, 20);
});
