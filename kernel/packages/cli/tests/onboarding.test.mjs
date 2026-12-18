import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { onboardingStatePath } from "../dist/application/onboarding/state.js";
import { buildSteps } from "../dist/application/onboarding/steps.js";
import {
  onboard,
  onboardStatus,
} from "../dist/interfaces/cli/onboard-command.js";

function fakeIO(interactive, answers = []) {
  const lines = [];
  return {
    lines,
    io: {
      interactive,
      say: (line) => lines.push(line),
      ask: async (_question, fallback) => answers.shift() ?? fallback,
    },
  };
}

function fakeSteps(calls) {
  const make = (id, optional) => ({
    id,
    title: id,
    optional,
    async run() {
      calls.push(id);
      return "done";
    },
  });
  return [make("a", false), make("b", true), make("c", false)];
}

async function withTempRoot(fn) {
  const previous = process.env.OCEAN_ROOT;
  process.env.OCEAN_ROOT = await mkdtemp(
    path.join(os.tmpdir(), "ocean-onboard-"),
  );
  try {
    await fn();
  } finally {
    if (previous === undefined) delete process.env.OCEAN_ROOT;
    else process.env.OCEAN_ROOT = previous;
  }
}

test("completes once, then a second run is a no-op", async () => {
  await withTempRoot(async () => {
    const calls = [];
    await onboard({ io: fakeIO(true).io, steps: fakeSteps(calls) });
    assert.deepEqual(calls, ["a", "b", "c"]);
    const state = JSON.parse(await readFile(onboardingStatePath(), "utf8"));
    assert.deepEqual(state.steps, { a: "done", b: "done", c: "done" });
    const second = fakeIO(true);
    await onboard({ io: second.io, steps: fakeSteps(calls) });
    assert.deepEqual(calls, ["a", "b", "c"]);
    assert.match(second.lines.join("\n"), /complete/);
  });
});

test("non-interactive skips optional steps without prompting", async () => {
  await withTempRoot(async () => {
    const calls = [];
    await onboard({ io: fakeIO(false).io, steps: fakeSteps(calls) });
    assert.deepEqual(calls, ["a", "c"]);
    const state = JSON.parse(await readFile(onboardingStatePath(), "utf8"));
    assert.equal(state.steps.b, "skipped");
  });
});

test("an interrupted run resumes at the first pending step", async () => {
  await withTempRoot(async () => {
    const calls = [];
    const steps = fakeSteps(calls);
    steps[1].run = async () => {
      throw new Error("interrupted");
    };
    await assert.rejects(
      onboard({ io: fakeIO(true).io, steps }),
      /interrupted/,
    );
    assert.deepEqual(calls, ["a"]);
    await onboard({ io: fakeIO(true).io, steps: fakeSteps(calls) });
    assert.deepEqual(calls, ["a", "b", "c"]);
  });
});

test("a new step id runs alone; --reset redoes one step", async () => {
  await withTempRoot(async () => {
    const calls = [];
    await onboard({ io: fakeIO(true).io, steps: fakeSteps(calls) });
    calls.length = 0;
    const extended = [
      ...fakeSteps(calls),
      {
        id: "d",
        title: "d",
        optional: false,
        run: async () => {
          calls.push("d");
          return "done";
        },
      },
    ];
    await onboard({ io: fakeIO(true).io, steps: extended });
    assert.deepEqual(calls, ["d"]);
    calls.length = 0;
    await onboard({ io: fakeIO(true).io, steps: extended, reset: "b" });
    assert.deepEqual(calls, ["b"]);
    await assert.rejects(
      onboard({ io: fakeIO(true).io, steps: extended, reset: "nope" }),
      /Unknown onboarding step/,
    );
  });
});

test("status lists every step without running any", async () => {
  await withTempRoot(async () => {
    const calls = [];
    const steps = fakeSteps(calls);
    await onboard({ io: fakeIO(false).io, steps });
    calls.length = 0;
    const lines = [];
    await onboardStatus(steps, (line) => lines.push(line));
    assert.deepEqual(calls, []);
    assert.match(lines[0], /^done\s+a/);
    assert.match(lines[1], /^skipped\s+b/);
  });
});

test("the hook step prints the checkout's entry", async () => {
  const { buildSteps } = await import(
    "../dist/application/onboarding/steps.js"
  );
  const hooks = buildSteps({ setup: async () => {}, wrappers: {} }).find(
    (step) => step.id === "hooks",
  );
  const { io, lines } = fakeIO(true);
  await hooks.run(io);
  const text = lines.join("\n");
  assert.match(
    text,
    /node "\$HOME\/ocean\/kernel\/packages\/cli\/dist\/main\.js" client sync/,
  );
  assert.doesNotMatch(text, /release/);
});

// T-296 P3: the connect step over fake client operations — never a real client config.
function fakeClients(plans, hooks = [], native = [], approved = []) {
  const calls = { apply: [], verify: [], applyHooks: [], applyNative: [] };
  return {
    calls,
    clients: {
      plan: async () => plans,
      apply: async (ids) => {
        calls.apply.push(ids);
        return {
          batch: "b1",
          results: ids.map((client) => ({ client, result: "written" })),
        };
      },
      verify: async (client) => {
        calls.verify.push(client);
        return { ok: client !== "codex", detail: "checked" };
      },
      hooks: async () => hooks,
      approved: async () => approved,
      native: async () => native,
      applyNative: async (batch) => {
        calls.applyNative.push(batch);
        return native
          .filter((item) => item.status === "change")
          .map((item) => ({ client: item.client, result: "written" }));
      },
      applyHooks: async (batch) => {
        calls.applyHooks.push(batch);
        return hooks
          .filter((hook) => hook.status === "change")
          .map((hook) => ({
            client: hook.client,
            event: hook.event,
            result: "written",
          }));
      },
    },
  };
}

const plan = (client, status, extra = {}) => ({
  client,
  label: client,
  installed: true,
  status,
  ops: status === "change" ? [{ kind: "set", key: "ocean" }] : [],
  file: `~/.${client}`,
  reason: "why",
  fallback: "other way",
  ...extra,
});

async function connectStep(plans, hooks, native) {
  const { buildSteps } = await import(
    "../dist/application/onboarding/steps.js"
  );
  const fake = fakeClients(plans, hooks, native);
  const step = buildSteps({
    setup: async () => {},
    wrappers: {},
    clients: fake.clients,
  }).find((item) => item.id === "connect");
  return { step, calls: fake.calls };
}

const PLANS = [
  plan("cursor", "change"),
  plan("codex", "change"),
  plan("claude-code", "current"),
  plan("opencode", "manual", { snippet: '{"ocean":{}}' }),
  plan("chatgpt", "unsupported"),
  plan("ghost", "change", { installed: false }),
];

test("connect shows one review and applies every pending client on one yes", async () => {
  const { step, calls } = await connectStep(PLANS);
  const asked = [];
  const { io, lines } = fakeIO(true);
  io.ask = async (question, fallback) => {
    asked.push(question);
    return fallback;
  };
  assert.equal(await step.run(io), "done");
  assert.equal(asked.length, 1);
  assert.deepEqual(calls.apply, [["cursor", "codex"]]);
  assert.deepEqual(calls.verify, ["cursor", "codex"]);
  const text = lines.join("\n");
  assert.match(text, /claude-code\n\s+connect\s+connected/);
  assert.match(text, /Hand edit for opencode .*\{"ocean":\{\}\}/);
  assert.match(
    text,
    /chatgpt\n\s+connect\s+unsupported: why; fallback: other way/,
  );
  assert.doesNotMatch(text, /ghost/);
  assert.match(text, /restore --batch b1/);
  assert.match(text, /cursor: PROVEN/);
  assert.match(text, /codex: NOT READY/);
  assert.match(text, /ocean_ping/);
});

test("connect writes nothing without a terminal or when declined", async () => {
  const quiet = await connectStep(PLANS);
  assert.equal(await quiet.step.run(fakeIO(false).io), "skipped");
  assert.deepEqual(quiet.calls.apply, []);
  const declined = await connectStep(PLANS);
  assert.equal(await declined.step.run(fakeIO(true, ["n"]).io), "skipped");
  assert.deepEqual(declined.calls.apply, []);
});

test("connect with nothing pending asks nothing and is done", async () => {
  const { step, calls } = await connectStep([plan("cursor", "current")]);
  const { io, lines } = fakeIO(true);
  io.ask = async () => assert.fail("must not prompt");
  assert.equal(await step.run(io), "done");
  assert.deepEqual(calls.apply, []);
  assert.match(lines.join("\n"), /already connected/);
});

test("connect puts session hooks in the same review and applies them under the same batch", async () => {
  const hooks = [
    {
      client: "codex",
      event: "SessionEnd",
      file: "~/.codex/hooks.json",
      status: "change",
    },
    {
      client: "claude-code",
      event: "SessionStart",
      file: "~/.claude/settings.json",
      status: "current",
    },
    {
      client: "gemini",
      event: "SessionStart",
      file: "~/.gemini/settings.json",
      status: "manual",
      reason: "not canonical",
      snippet: "hooks.SessionStart += {}",
    },
  ];
  const { step, calls } = await connectStep([plan("codex", "current")], hooks);
  const asked = [];
  const { io, lines } = fakeIO(true);
  io.ask = async (question, fallback) => {
    asked.push(question);
    return fallback;
  };
  assert.equal(await step.run(io), "done");
  assert.equal(asked.length, 1);
  assert.match(asked[0], /0 MCP entries, 1 session hooks, 0 native-memory/);
  assert.deepEqual(calls.apply, [[]]);
  assert.deepEqual(calls.applyHooks, ["b1"]);
  const text = lines.join("\n");
  assert.match(
    text,
    /capture\s+session-end hook records each finished session \(will add in ~\/\.codex\/hooks\.json\)/,
  );
  assert.match(
    text,
    /claude-code\n\s+connect\s+n\/a\n\s+trigger\s+session-start hook loads Ocean's context\n/,
  );
  assert.match(
    text,
    /trigger\s+session-start hook loads Ocean's context \(hand edit needed: not canonical; add hooks/,
  );
  assert.match(text, /codex SessionEnd hook: written/);
});

test("connect lists native-memory policies and applies the settable ones in the same batch", async () => {
  const native = [
    {
      client: "gemini",
      status: "change",
      file: "~/.gemini/settings.json",
      setting: 'tools.exclude += "save_memory"',
    },
    {
      client: "cursor",
      status: "uncaptured",
      reason: "left on: Cursor keeps its Memories in the app",
    },
    {
      client: "chatgpt",
      status: "capture",
      reason: "left on: the daily `ocean pull` proposes its memory",
    },
    {
      client: "codex",
      status: "current",
      setting: "[memories] use_memories = false",
    },
  ];
  const { step, calls } = await connectStep(
    [plan("gemini", "current")],
    [],
    native,
  );
  const { io, lines } = fakeIO(true);
  assert.equal(await step.run(io), "done");
  assert.deepEqual(calls.applyNative, ["b1"]);
  const text = lines.join("\n");
  assert.match(text, /capture\s+own memory: will set tools\.exclude/);
  assert.match(text, /own memory NOT captured \(left on: Cursor/);
  assert.match(text, /own memory captured: left on/);
  assert.match(text, /own memory governed: \[memories\]/);
  assert.match(text, /gemini native memory: written/);
});

test("connect shows one card per client with its live call, the backup and the consent", async () => {
  const { buildSteps } = await import(
    "../dist/application/onboarding/steps.js"
  );
  const fake = fakeClients(
    [
      plan("cursor", "change", { nativeMemory: "none" }),
      plan("codex", "current"),
    ],
    [],
    [],
  );
  fake.clients.lastCalls = async () => ({
    codex: new Date(Date.now() - 5 * 60_000).toISOString(),
  });
  const step = buildSteps({
    setup: async () => {},
    wrappers: {},
    clients: fake.clients,
  }).find((item) => item.id === "connect");
  const asked = [];
  const { io, lines } = fakeIO(true);
  io.ask = async (question, fallback) => {
    asked.push(question);
    return fallback;
  };
  assert.equal(await step.run(io), "done");
  const text = lines.join("\n");
  assert.match(text, /connect → trigger → capture → live/);
  assert.match(
    text,
    /cursor\n\s+connect\s+will set ocean in ~\/\.cursor\n\s+trigger\s+server instructions: .*\n\s+capture\s+it keeps no memory of its own\n\s+live\s+no Ocean call recorded yet/,
  );
  assert.match(text, /codex\n(.*\n){3}\s+live\s+last Ocean call 5m ago/);
  assert.match(text, /\.ocean-backup-<batch>/);
  assert.match(text, /ocean uninstall/);
  assert.match(asked[0], /allow the capture above/);
});

test("a completed connect step reopens only for a new, unapproved client", async () => {
  const { buildSteps } = await import(
    "../dist/application/onboarding/steps.js"
  );
  const make = (plans, approved) =>
    buildSteps({
      setup: async () => {},
      wrappers: {},
      clients: fakeClients(plans, [], [], approved).clients,
    }).find((item) => item.id === "connect");
  assert.equal(
    await make([plan("cursor", "change")], ["cursor"]).reopen(),
    null,
  );
  assert.equal(await make([plan("cursor", "current")], []).reopen(), null);
  assert.match(
    await make(
      [plan("cursor", "change"), plan("qwen", "change")],
      ["cursor"],
    ).reopen(),
    /new client\(s\) to connect: qwen/,
  );
  // onboard() turns that reason into a rerun of the step alone.
  await withTempRoot(async () => {
    const calls = [];
    const steps = fakeSteps(calls);
    steps[0].reopen = async () => null;
    steps[2].reopen = async () => "new client(s) to connect: qwen";
    await onboard({ io: fakeIO(true).io, steps });
    calls.length = 0;
    const second = fakeIO(true);
    await onboard({ io: second.io, steps });
    assert.deepEqual(calls, ["c"]);
    assert.match(second.lines.join("\n"), /Reopening c: new client/);
  });
});

// T-328 P7: the new-client detector is its own yes, asked after the client changes or when
// every client is already connected, and applied under the apply's batch when there is one.
test("connect offers the client detector on its own yes, in the apply's batch", async () => {
  const { buildSteps, DETECTOR_QUESTION } = await import(
    "../dist/application/onboarding/steps.js"
  );
  const build = (plans, status) => {
    const fake = fakeClients(plans);
    fake.calls.applyDetector = [];
    fake.clients.detector = async () => [
      { client: "ocean", file: "~/x.plist", status },
    ];
    fake.clients.applyDetector = async (batch) => {
      fake.calls.applyDetector.push(batch ?? null);
      return [{ client: "ocean", result: "written" }];
    };
    const step = buildSteps({
      setup: async () => {},
      wrappers: {},
      clients: fake.clients,
    }).find((item) => item.id === "connect");
    return { step, calls: fake.calls };
  };

  const pending = build([plan("cursor", "change")], "change");
  const first = fakeIO(true, ["y", "y"]);
  assert.equal(await pending.step.run(first.io), "done");
  assert.deepEqual(pending.calls.applyDetector, ["b1"]);
  assert.ok(first.lines.includes("  client detector: written"));

  const connected = build([plan("cursor", "current")], "change");
  assert.equal(await connected.step.run(fakeIO(true, ["y"]).io), "done");
  assert.deepEqual(connected.calls.applyDetector, [null]);

  const declined = build([plan("cursor", "current")], "change");
  await declined.step.run(fakeIO(true, ["n"]).io);
  assert.deepEqual(declined.calls.applyDetector, []);

  const current = build([plan("cursor", "current")], "current");
  const quiet = fakeIO(true, []);
  await current.step.run(quiet.io);
  assert.deepEqual(current.calls.applyDetector, []);

  const headless = build([plan("cursor", "current")], "change");
  await headless.step.run(fakeIO(false).io);
  assert.deepEqual(headless.calls.applyDetector, []);
  assert.match(DETECTOR_QUESTION, /nothing is edited without your yes/);
});

// T-367 P4: the projects step names the accounts and links the Claude projects Ocean has none for.
function projectsDeps(overrides = {}) {
  const calls = [];
  const account = { id: "aaaaaaaa-0000", org: "bbbbbbbb-0000", active: true };
  return {
    calls,
    projects: {
      accounts: async () => ({ accounts: [account], active: account }),
      labelAccount: async (each, label) =>
        calls.push(["label", each.id, label]),
      warnings: async () => [
        {
          code: "UNLINKED_CLAUDE_PROJECT",
          subject: "Shop Chat",
          message: "m",
          fix: 'ocean project link "Shop Chat" <id>',
        },
        { code: "NAME_TYPO", subject: "x", message: "m", fix: "f" },
      ],
      link: async (name, id, active) => {
        calls.push(["link", name, id, active?.id]);
        return {};
      },
      linkNew: async (name, category, active) =>
        calls.push(["new", name, category, active?.id]),
      ...overrides,
    },
  };
}

const projectsStep = (deps) =>
  buildSteps({
    setup: async () => {},
    wrappers: {},
    clients: {},
    ...deps,
  }).find((step) => step.id === "projects");

test("projects step labels the account and links an unlinked Claude project to the active account", async () => {
  const { calls, projects } = projectsDeps();
  const run = fakeIO(true, ["org", "shop"]);
  assert.equal(await projectsStep({ projects }).run(run.io), "done");
  assert.deepEqual(calls, [
    ["label", "aaaaaaaa-0000", "org"],
    ["link", "Shop Chat", "shop", "aaaaaaaa-0000"],
  ]);
});

test("projects step can create a project, and leaves a skipped or conflicting name for later", async () => {
  const made = projectsDeps();
  assert.equal(
    await projectsStep({ projects: made.projects }).run(
      fakeIO(true, ["", "new", "personal"]).io,
    ),
    "done",
  );
  assert.deepEqual(made.calls, [
    ["new", "Shop Chat", "personal", "aaaaaaaa-0000"],
  ]);
  assert.equal(
    await projectsStep(projectsDeps()).run(fakeIO(true, ["", ""]).io),
    "skipped",
  );
  const clash = projectsDeps({ link: async () => ({ conflict: "other" }) });
  const run = fakeIO(true, ["", "shop"]);
  assert.equal(
    await projectsStep({ projects: clash.projects }).run(run.io),
    "skipped",
  );
  assert.match(run.lines.join("\n"), /already belongs to project other/);
});

test("projects step prints the fixes without a terminal and changes nothing", async () => {
  const { calls, projects } = projectsDeps();
  const run = fakeIO(false);
  assert.equal(await projectsStep({ projects }).run(run.io), "skipped");
  assert.deepEqual(calls, []);
  assert.match(run.lines.join("\n"), /ocean project link "Shop Chat"/);
});

test("projects step is done at once when nothing is unlinked, and reopens when something is", async () => {
  const clean = projectsDeps({
    accounts: async () => ({ accounts: [] }),
    warnings: async () => [],
  });
  const step = projectsStep({ projects: clean.projects });
  assert.equal(await step.run(fakeIO(false).io), "done");
  assert.equal(await step.reopen(), null);
  assert.match(
    await projectsStep(projectsDeps()).reopen(),
    /1 Claude project\(s\)/,
  );
});
