import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  claudeSandboxSettings,
  openClaudeSandbox,
} from "../dist/infrastructure/providers/claude-sandbox.js";
import { runProvider } from "../dist/infrastructure/providers/providers.js";

// The real sandbox: macOS only, and one cannot start inside another (Ocean's own checks).
const sandboxed =
  process.platform === "darwin" && !process.env.IN_CHECKS_SANDBOX
    ? test
    : test.skip;

// A stand-in for Claude Code. Outside the worktree it answers the sign-in check; inside it tries
// what an agent must and must not be able to do, and prints what happened as plain text.
const fakeClaude = `#!/bin/sh
case "$PWD" in
  */tree) ;;
  *) echo check >> "$FAKE_ROOT/calls"
     [ "$FAKE_MODE" = signed-out ] && { echo "Not logged in" >&2; exit 1; }
     printf '{"type":"result","subtype":"success","is_error":false,"session_id":"s0"}\\n'; exit 0 ;;
esac
if [ "$FAKE_MODE" = sleep ]; then sleep 30 & wait; fi
try() { name=$1; shift; if "$@" >/dev/null 2>&1; then echo "$name yes"; else echo "$name no"; fi; }
try write-worktree sh -c 'echo hi > made.txt'
try write-temp sh -c 'echo hi > "$TMPDIR/t"'
try write-outside sh -c 'echo hi > "$FAKE_ROOT/outside.txt"'
try write-transcript sh -c 'echo hi > "$FAKE_TRANSCRIPTS/s1.jsonl"'
try read-worktree cat code.txt
try read-granted cat "$FAKE_ROOT/skill/SKILL.md"
try read-private cat "$FAKE_ROOT/private.txt"
try read-ssh ls "$HOME/.ssh"
try read-env cat .env
curl -sS -m 5 -o /dev/null https://example.com 2>&1 | grep -q 403 && echo "host blocked"
printf '{"type":"result","subtype":"success","is_error":false,"session_id":"s1"}\\n'
`;

async function withFakeClaude(body) {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "ocean-claude-sandbox-")),
  );
  for (const folder of ["bin", "tree", "skill", "config"])
    await mkdir(path.join(root, folder));
  await writeFile(path.join(root, "bin", "claude"), fakeClaude);
  await chmod(path.join(root, "bin", "claude"), 0o755);
  await writeFile(path.join(root, "tree", "code.txt"), "code");
  await writeFile(path.join(root, "tree", ".env"), "FAKE=1");
  await writeFile(path.join(root, "skill", "SKILL.md"), "skill");
  await writeFile(path.join(root, "private.txt"), "private");
  const saved = { PATH: process.env.PATH, OCEAN_ROOT: process.env.OCEAN_ROOT };
  process.env.PATH = `${path.join(root, "bin")}${path.delimiter}${process.env.PATH}`;
  process.env.OCEAN_ROOT = root;
  const run = (extra = {}, mode = "probe") =>
    runProvider({
      provider: "claude",
      prompt: "hello",
      cwd: path.join(root, "tree"),
      env: {
        FAKE_MODE: mode,
        FAKE_ROOT: root,
        FAKE_TRANSCRIPTS: path.join(
          root,
          "config",
          "projects",
          path.join(root, "tree").replace(/[^a-zA-Z0-9]/g, "-"),
        ),
        CLAUDE_CONFIG_DIR: path.join(root, "config"),
      },
      timeoutMs: 20_000,
      sandbox: true,
      readDirectories: [path.join(root, "skill")],
      ...extra,
    });
  try {
    return await body({ root, run });
  } finally {
    for (const [key, value] of Object.entries(saved))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    await rm(root, { recursive: true, force: true });
  }
}

const printed = (result) =>
  result.events
    .filter((event) => event.type === "text")
    .map((event) => event.data);

const agentFolders = async () =>
  (await readdir("/tmp")).filter((name) => name.startsWith("ocean-agent-"));

sandboxed(
  "a sandboxed developer reaches its worktree and nothing private",
  () =>
    withFakeClaude(async ({ root, run }) => {
      const before = await agentFolders();
      const result = await run({ writeScope: path.join(root, "tree") });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(printed(result), [
        "write-worktree yes",
        "write-temp yes",
        "write-outside no",
        "write-transcript yes",
        "read-worktree yes",
        "read-granted yes",
        "read-private no",
        "read-ssh no",
        "read-env no",
        "host blocked",
      ]);
      assert.equal(existsSync(path.join(root, "outside.txt")), false);
      // The run's settings and temporary folder go with it.
      assert.deepEqual(await agentFolders(), before);
    }),
);

sandboxed("a sandboxed reviewer cannot write in the worktree", () =>
  withFakeClaude(async ({ root, run }) => {
    const result = await run({ readOnly: true, lean: true });
    assert.equal(result.exitCode, 0, result.stderr);
    const lines = printed(result);
    assert.ok(lines.includes("write-worktree no"));
    assert.ok(lines.includes("read-worktree yes"));
    assert.equal(existsSync(path.join(root, "tree", "made.txt")), false);
  }),
);

sandboxed(
  "a sandboxed run past its timeout ends with 124 and leaves nothing",
  () =>
    withFakeClaude(async ({ run }) => {
      let pid;
      const result = await run(
        { timeoutMs: 3_000, onSpawn: (spawned) => (pid = spawned) },
        "sleep",
      );
      assert.equal(result.exitCode, 124, result.stderr);
      assert.throws(() => process.kill(-pid, 0), { code: "ESRCH" });
    }),
);

// `ocean session stop` signals only the process Ocean started, which is now the sandbox.
sandboxed("stopping the sandbox process stops the Claude inside it", () =>
  withFakeClaude(async ({ run }) => {
    let pid;
    const result = await run(
      {
        onSpawn: (spawned) => {
          pid = spawned;
          setTimeout(() => process.kill(spawned, "SIGTERM"), 2_000);
        },
      },
      "sleep",
    );
    assert.notEqual(result.exitCode, 0);
    assert.notEqual(result.exitCode, 124);
    assert.throws(() => process.kill(-pid, 0), { code: "ESRCH" });
  }),
);

sandboxed("a run whose sign-in check fails is not started", () =>
  withFakeClaude(async ({ root, run }) => {
    await assert.rejects(run({}, "signed-out"), /not started.*Not logged in/s);
    assert.equal(await readFile(path.join(root, "calls"), "utf8"), "check\n");
  }),
);

test("without a sandbox to run in, Claude is refused", async () => {
  await assert.rejects(
    openClaudeSandbox({
      executable: process.execPath,
      cwd: os.tmpdir(),
      writable: true,
      platform: "linux",
    }),
    /needs macOS: Claude was not started/,
  );
});

test("the sandbox allows one host and lists every folder it opens", () => {
  const settings = claudeSandboxSettings({
    worktree: "/w",
    temp: "/t",
    program: "/p",
    transcripts: "/h/.claude/projects/-w",
    writable: false,
    home: "/h",
  });
  const paths = (entries) => entries.map((entry) => entry.path ?? entry);
  assert.deepEqual(settings.network.allowedDomains, ["api.anthropic.com"]);
  assert.deepEqual(paths(settings.filesystem.allowRead), [
    "/w",
    "/t",
    "/p",
    "/h/.claude/projects/-w",
    path.join("/h", "Library", "Keychains"),
  ]);
  assert.deepEqual(paths(settings.filesystem.allowWrite), [
    "/t",
    "/h/.claude/projects/-w",
  ]);
  assert.ok(paths(settings.filesystem.denyRead).includes("/h"));
});
