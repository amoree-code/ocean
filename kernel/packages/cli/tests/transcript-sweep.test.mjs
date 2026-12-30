import assert from "node:assert/strict";
import {
  appendFile,
  mkdir,
  mkdtemp,
  utimes,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setSessionFacts } from "@ocean/brain/memory/memory-audit.js";
import {
  FACTS_CLAIM_EVENT,
  readTranscriptSlice,
  runSessionFacts,
} from "@ocean/work/sessions/hooks/session-facts-hook.js";
import {
  announceAlarm,
  captureAlarm,
  lastSweep,
  sweepTranscripts,
} from "@ocean/work/sessions/hooks/transcript-sweep.js";
import { defaultSessionStoreFactory } from "../dist/composition/runtime.js";

const HOUR = 60 * 60_000;
const line = (role, text, extra = {}) =>
  `${JSON.stringify({ type: role, message: { role, content: text }, ...extra })}\n`;
const EMPTY = '{"facts":[]}';

async function inWorkspace(run) {
  const previous = process.env.OCEAN_ROOT;
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-sweep-"));
  process.env.OCEAN_ROOT = root;
  try {
    await setSessionFacts(true);
    const home = path.join(root, "home");
    const folder = path.join(home, ".claude", "projects", "-w");
    await mkdir(folder, { recursive: true });
    // A transcript last written two hours ago unless the test says otherwise.
    const transcript = async (id, text, ageMs = 2 * HOUR) => {
      const file = path.join(folder, `${id}.jsonl`);
      await writeFile(file, text);
      const at = new Date(Date.now() - ageMs);
      await utimes(file, at, at);
      return file;
    };
    await run({ root, home, transcript });
  } finally {
    if (previous === undefined) delete process.env.OCEAN_ROOT;
    else process.env.OCEAN_ROOT = previous;
  }
}

// Forty long messages, each with its own marker: about seven pieces.
const longTalk = () =>
  Array.from({ length: 40 }, (_, i) =>
    line("user", `I decided marker-${i}. ${"word ".repeat(700)}`),
  ).join("");
const markers = (prompts) =>
  new Set(prompts.join("\n").match(/marker-\d+/g) ?? []);

test("a long conversation is read whole, in pieces, each turn once", async () => {
  await inWorkspace(async ({ root, transcript }) => {
    const file = await transcript("long", longTalk());
    const prompts = [];
    const run = await runSessionFacts(
      { session_id: "long", transcript_path: file, cwd: root },
      defaultSessionStoreFactory,
      "claude",
      () => async (prompt) => {
        prompts.push(prompt);
        return EMPTY;
      },
    );
    assert.equal(run.status, "done");
    assert.equal(markers(prompts).size, 40);
    assert.ok(prompts.length > 1);
    const seen = prompts.join("\n").match(/marker-\d+/g);
    assert.equal(seen.length, 40, "no turn is sent twice");
  });
});

test("a piece ends at a turn and the next one starts there; text outside ASCII keeps its offset", async () => {
  await inWorkspace(async ({ transcript }) => {
    const text = `قررت استخدم هذا. ${"كلمة ".repeat(700)}`;
    const file = await transcript(
      "ar",
      Array.from({ length: 12 }, () => line("user", text)).join(""),
    );
    let from = 0;
    let turns = 0;
    for (;;) {
      const slice = await readTranscriptSlice(file, "claude", from, {
        piece: true,
      });
      turns += slice.turns.length;
      from = slice.offset;
      if (!slice.more) break;
    }
    assert.equal(turns, 12);
    assert.equal(from, Buffer.byteLength(line("user", text)) * 12);
  });
});

test("a failed piece keeps the ones before it and is read again", async () => {
  await inWorkspace(async ({ root, transcript }) => {
    const file = await transcript("halfway", longTalk());
    const payload = {
      session_id: "halfway",
      transcript_path: file,
      cwd: root,
    };
    const prompts = [];
    let calls = 0;
    const failing = async (prompt) => {
      if (++calls === 3) return null;
      prompts.push(prompt);
      return EMPTY;
    };
    const first = await runSessionFacts(
      payload,
      defaultSessionStoreFactory,
      "claude",
      () => failing,
    );
    assert.equal(first.status, "failed");
    const second = await runSessionFacts(
      payload,
      defaultSessionStoreFactory,
      "claude",
      () => failing,
    );
    assert.equal(second.status, "done");
    assert.equal(markers(prompts).size, 40);
    assert.equal(prompts.join("\n").match(/marker-\d+/g).length, 40);
  });
});

test("a run that died mid-call is taken over later, not skipped", async (t) => {
  await inWorkspace(async ({ root, transcript }) => {
    const file = await transcript("dead", line("user", "I decided marker-1."));
    const payload = { session_id: "dead", transcript_path: file, cwd: root };
    const prompts = [];
    const model = () => async (prompt) => {
      prompts.push(prompt);
      return EMPTY;
    };
    // The claim a killed process leaves behind: recorded, never reported on.
    const store = await defaultSessionStoreFactory();
    store.create({
      sessionId: "dead",
      taskId: null,
      provider: "claude",
      providerSessionId: "dead",
      parentSessionId: null,
      profile: "desktop:claude",
      profileIdentity: "",
      workingDirectory: root,
      resumeData: null,
      projectId: null,
    });
    const size = Buffer.byteLength(line("user", "I decided marker-1."));
    store.appendEvent(
      "dead",
      FACTS_CLAIM_EVENT,
      JSON.stringify({ transcript: file, from: 0, to: size }),
    );
    store.close();
    const early = await runSessionFacts(
      payload,
      defaultSessionStoreFactory,
      "claude",
      model,
    );
    assert.equal(early.status, "busy");
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() + HOUR });
    const late = await runSessionFacts(
      payload,
      defaultSessionStoreFactory,
      "claude",
      model,
    );
    t.mock.timers.reset();
    assert.equal(late.status, "done");
    assert.equal(markers(prompts).size, 1);
  });
});

test("the sweep saves conversations no hook reported, once, and leaves open and scripted ones", async () => {
  await inWorkspace(async ({ home, transcript }) => {
    const missed = await transcript(
      "missed",
      line("user", "I decided marker-1.", { cwd: home }),
    );
    await transcript("open", line("user", "I decided marker-2."), 60_000);
    await transcript(
      "script",
      line("user", "I decided marker-3.", { entrypoint: "sdk-cli" }),
    );
    const prompts = [];
    const options = {
      home,
      openStore: defaultSessionStoreFactory,
      completer: () => async (prompt) => {
        prompts.push(prompt);
        return EMPTY;
      },
    };
    const first = await sweepTranscripts(options);
    assert.deepEqual(
      [first.found, first.read, first.open, first.unread],
      [3, 1, 1, 0],
    );
    assert.deepEqual([...markers(prompts)], ["marker-1"]);
    assert.equal((await sweepTranscripts(options)).read, 0);
    assert.equal(prompts.length, 1);
    // A conversation picked up again is read from where it stopped.
    await appendFile(missed, line("user", "I decided marker-4."));
    const at = new Date(Date.now() - HOUR);
    await utimes(missed, at, at);
    assert.equal((await sweepTranscripts(options)).read, 1);
    assert.ok(!prompts[1].includes("marker-1"));
    assert.ok(prompts[1].includes("marker-4"));
  });
});

test("a backlog is worked off over runs, oldest first", async () => {
  await inWorkspace(async ({ home, transcript }) => {
    for (let i = 0; i < 3; i++)
      await transcript(
        `s${i}`,
        line("user", `I decided marker-${i}.`),
        (10 - i) * HOUR,
      );
    const prompts = [];
    const options = {
      home,
      limit: 2,
      openStore: defaultSessionStoreFactory,
      completer: () => async (prompt) => {
        prompts.push(prompt);
        return EMPTY;
      },
    };
    const first = await sweepTranscripts(options);
    assert.deepEqual([first.read, first.unread], [2, 1]);
    assert.deepEqual([...markers(prompts)], ["marker-0", "marker-1"]);
    assert.equal((await sweepTranscripts(options)).read, 1);
  });
});

test("saving that fails raises the alarm after an hour, once a day, and clears when it works", async () => {
  await inWorkspace(async ({ home, transcript }) => {
    await transcript("s", line("user", "I decided marker-1."));
    const start = Date.now();
    const at = (ms) => new Date(start + ms);
    const sweep = (now, completer) =>
      sweepTranscripts({
        home,
        now,
        openStore: defaultSessionStoreFactory,
        completer,
      });
    await sweep(at(0), () => null);
    assert.equal(await captureAlarm(start + 60_000), null);
    await sweep(at(2 * HOUR), () => null);
    assert.match(await captureAlarm(start + 2 * HOUR), /not being saved: 1/);
    const sent = [];
    const send = async (message) => sent.push(message);
    await announceAlarm(send, start + 2 * HOUR);
    await sweep(at(3 * HOUR), () => null);
    await announceAlarm(send, start + 3 * HOUR);
    assert.equal(sent.length, 1);
    await sweep(at(4 * HOUR), () => async () => EMPTY);
    assert.equal(await captureAlarm(start + 4 * HOUR), null);
    assert.equal((await lastSweep()).read, 1);
    // The reader itself stopping is an alarm too.
    assert.match(await captureAlarm(start + 40 * HOUR), /last ran at/);
  });
});
