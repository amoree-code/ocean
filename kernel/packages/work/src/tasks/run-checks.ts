import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { type CommandRunner, isAllowedCommand } from "./verify-task.js";

// The checks step of a dispatch: the project's own `verify` commands, run by fixed code (no
// model) against a change an agent wrote. That is agent-written code running on the owner's
// machine, so it runs in a macOS sandbox: nothing outside the worktree is readable except the
// system and the Node install, and the network is localhost only.

const exec = promisify(execFile);
const TIMEOUT_MS = 600_000;
const OUTPUT_TAIL = 4_000;
const OUTPUT_KEPT = 4_000_000;
// A test runner prints a failure where it happens, often far above the end of the log.
const FAILURE_LINE = /^\s*(not ok\b|✖)/;

// What a failed command is reported with: its first failures, then how it ended.
export function failureOutput(output: string): string {
  const lines = output.split("\n");
  const at = lines.findIndex((line) => FAILURE_LINE.test(line));
  const tail = output.slice(-OUTPUT_TAIL);
  if (at < 0 || tail.includes(lines[at])) return tail;
  const first = lines
    .slice(at, at + 25)
    .join("\n")
    .slice(0, OUTPUT_TAIL / 2);
  return `${first}\n[...]\n${output.slice(-OUTPUT_TAIL / 2)}`;
}

// Files that decide what runs during an install or a check. A change to one stops the checks:
// the owner reads it first.
const PROTECTED_FILE =
  /(^|\/)(package(-lock)?\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|\.npmrc|\.pnpmfile\.[cm]?js|biome\.jsonc?|tsconfig[^/]*\.json|lefthook[^/]*\.ya?ml|\.mcp\.json|opencode\.json)$/i;
const PROTECTED_DIR =
  /(^|\/)(\.github|\.husky|\.claude|\.codex|\.gemini|\.cursor)\//i;

export const protectedFiles = (files: string[]) =>
  files.filter((file) => PROTECTED_FILE.test(file) || PROTECTED_DIR.test(file));

// `(deny default)`: everything the checks may do is on this list.
const PROFILE = `(version 1)
(deny default)
(allow process-exec process-fork pseudo-tty)
(allow signal process-info* (target same-sandbox))
(allow sysctl-read file-read-metadata)
(allow file-read* (literal "/")
  (subpath "/usr") (subpath "/bin") (subpath "/sbin") (subpath "/System") (subpath "/Library")
  (subpath "/Applications/Xcode.app") (subpath "/private/etc") (subpath "/private/var/db")
  (subpath "/private/var/select") (subpath "/dev")
  (subpath (param "NODE")) (subpath (param "COREPACK")))
(allow file-read* file-write* (subpath (param "WORK")) (subpath (param "TEMP"))
  (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper")
  (literal "/dev/ptmx") (regex #"^/dev/ttys[0-9]+$") (regex #"^/private/tmp/ocean-"))
(allow file-ioctl (subpath "/dev"))
(allow network-bind network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))
(allow network* (local unix-socket (subpath (param "TEMP"))) (remote unix-socket (subpath (param "TEMP"))))
(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.FSEvents"))
`;

// One command in the sandbox, with an empty HOME and none of the caller's environment.
export const sandboxedRunner: CommandRunner = async (command, cwd) => {
  if (process.platform !== "darwin")
    return {
      exitCode: 1,
      output: "checks need the macOS sandbox: nothing was run",
    };
  // Under /tmp, not os.tmpdir(): a unix socket path must stay short.
  const temp = await realpath(await mkdtemp("/tmp/ocean-checks-"));
  const home = path.join(temp, "home");
  const tmp = path.join(temp, "tmp");
  await mkdir(home);
  await mkdir(tmp);
  const node = await realpath(process.execPath);
  const corepack =
    process.env.COREPACK_HOME ??
    path.join(os.homedir(), ".cache", "node", "corepack");
  const params = {
    NODE: path.dirname(path.dirname(node)),
    COREPACK: corepack,
    WORK: await realpath(cwd),
    TEMP: temp,
  };
  try {
    return await new Promise((resolve) => {
      const child = spawn(
        "/usr/bin/sandbox-exec",
        [
          ...Object.entries(params).flatMap(([k, v]) => ["-D", `${k}=${v}`]),
          "-p",
          PROFILE,
          "/bin/sh",
          "-c",
          command,
        ],
        {
          cwd,
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            HOME: home,
            TMPDIR: tmp,
            PATH: `${path.dirname(node)}:/usr/bin:/bin:/usr/sbin:/sbin`,
            LANG: "en_US.UTF-8",
            CI: "true",
            // A sandbox cannot start another: tests of the sandbox itself skip on this.
            IN_CHECKS_SANDBOX: "1",
            COREPACK_HOME: corepack,
            COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
          },
        },
      );
      let output = "";
      const keep = (chunk: Buffer) => {
        output = (output + chunk.toString()).slice(-OUTPUT_KEPT);
      };
      child.stdout.on("data", keep);
      child.stderr.on("data", keep);
      // The whole process group, so nothing a check started outlives it.
      const stop = () => {
        try {
          if (child.pid) process.kill(-child.pid, "SIGKILL");
        } catch {}
      };
      const timer = setTimeout(stop, TIMEOUT_MS);
      child.on("error", (error) => {
        clearTimeout(timer);
        resolve({ exitCode: 1, output: error.message });
      });
      child.on("exit", stop);
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ exitCode: code ?? 1, output: failureOutput(output) });
      });
    });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
};

// Dependencies for the committed tree, from the local store only. It runs outside the sandbox
// (it needs the store), so no script and no pnpmfile of the change may run: `--ignore-scripts`,
// and the caller has already refused a change to any package file.
async function installDependencies(worktree: string): Promise<void> {
  const { stdout } = await exec(
    "git",
    ["ls-files", "-z", "pnpm-lock.yaml", "*/pnpm-lock.yaml"],
    { cwd: worktree },
  );
  for (const lockfile of stdout.split("\0").filter(Boolean))
    await exec(
      "pnpm",
      ["install", "--offline", "--frozen-lockfile", "--ignore-scripts"],
      {
        cwd: path.join(worktree, path.dirname(lockfile)),
        env: { ...process.env, CI: "true" },
        timeout: TIMEOUT_MS,
        maxBuffer: 20_000_000,
      },
    );
}

export type Checks = {
  // `none`: the project declares no check. `blocked`: nothing ran.
  state: "passed" | "failed" | "blocked" | "none";
  // One line for the task, the reviewer and the approval preview.
  summary: string;
  // What the failed commands printed.
  output: string;
};

export async function runChecks(input: {
  worktree: string;
  commands: string[];
  files: string[];
  run?: CommandRunner;
  install?: (worktree: string) => Promise<void>;
}): Promise<Checks> {
  const { worktree, commands } = input;
  const result = (state: Checks["state"], summary: string, output = "") => ({
    state,
    summary,
    output,
  });
  if (!commands.length)
    return result("none", "the project declares no check commands");
  const refused = commands.filter((c) => !isAllowedCommand(c, "project"));
  if (refused.length)
    return result(
      "blocked",
      `not run, refused check command: ${refused.join(", ")}`,
    );
  const touched = protectedFiles(input.files);
  if (touched.length)
    return result(
      "blocked",
      `not run, the change touches protected files: ${touched.join(", ")}`,
    );
  // Exactly the commit: an ignored file the agent left (a fake tool in node_modules) is gone.
  await exec("git", ["clean", "-xdfq"], { cwd: worktree });
  try {
    await (input.install ?? installDependencies)(worktree);
  } catch (error) {
    const failure = error as { stdout?: string; message: string };
    return result(
      "failed",
      "failed: dependency install",
      `${failure.message}\n${failure.stdout ?? ""}`.slice(-OUTPUT_TAIL),
    );
  }
  const failed: string[] = [];
  let output = "";
  for (const command of commands) {
    const done = await (input.run ?? sandboxedRunner)(command, worktree);
    if (done.exitCode === 0) continue;
    failed.push(command);
    output += `$ ${command} (exit ${done.exitCode})\n${done.output ?? ""}\n`;
  }
  return failed.length
    ? result("failed", `failed: ${failed.join(", ")}`, output)
    : result("passed", `passed: ${commands.join(", ")}`);
}
