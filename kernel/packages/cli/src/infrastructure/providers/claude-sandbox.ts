import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

// A dispatched Claude run works with nobody watching, so the operating system limits its process
// too, not only Ocean's tool guard: Anthropic's sandbox-runtime (`srt`) wraps macOS `sandbox-exec`
// and adds the proxy that limits the network by host name.

type LiteralPath = { path: string; literal: true };

export type ClaudeSandboxSettings = {
  network: { allowedDomains: string[]; deniedDomains: string[] };
  filesystem: {
    denyRead: (string | LiteralPath)[];
    allowRead: LiteralPath[];
    allowWrite: LiteralPath[];
    denyWrite: string[];
  };
};

export function claudeSandboxSettings(run: {
  worktree: string;
  temp: string;
  // The folder that holds the Claude program.
  program: string;
  // Claude's own folder for this worktree's transcripts.
  transcripts: string;
  writable: boolean;
  readDirectories?: readonly string[];
  home?: string;
}): ClaudeSandboxSettings {
  const home = run.home ?? os.homedir();
  const literal = (...paths: string[]) =>
    paths.map((entry): LiteralPath => ({ path: entry, literal: true }));
  return {
    // The model, and nothing else: telemetry and sign-in renewal hosts stay blocked.
    network: { allowedDomains: ["api.anthropic.com"], deniedDomains: [] },
    filesystem: {
      denyRead: [
        ...literal(
          home,
          "/Users",
          "/Volumes",
          "/private/tmp",
          "/private/var/folders",
        ),
        "**/.env",
        "**/.env.*",
      ],
      allowRead: literal(
        run.worktree,
        run.temp,
        run.program,
        run.transcripts,
        // Claude's sign-in is a keychain item. Read only: the run has no shell to query it with.
        path.join(home, "Library", "Keychains"),
        // Skills and context files the prompt points at, already limited to the profile's paths.
        ...(run.readDirectories ?? []),
      ),
      allowWrite: literal(
        ...(run.writable ? [run.worktree] : []),
        run.temp,
        run.transcripts,
      ),
      denyWrite: [],
    },
  };
}

export type ClaudeSandbox = {
  // The real path: a symlink in the home folder cannot be read from inside.
  executable: string;
  env: Record<string, string>;
  wrap: (
    command: string,
    args: string[],
  ) => { command: string; args: string[] };
  close: () => Promise<void>;
};

// Everything one sandboxed run needs, or an error. The caller never starts Claude without it.
export async function openClaudeSandbox(run: {
  executable: string;
  cwd: string;
  writable: boolean;
  readDirectories?: readonly string[];
  configDir?: string;
  platform?: NodeJS.Platform;
}): Promise<ClaudeSandbox> {
  if ((run.platform ?? process.platform) !== "darwin")
    throw new Error("The agent sandbox needs macOS: Claude was not started");
  let srt: string;
  try {
    srt = path.join(
      path.dirname(
        createRequire(import.meta.url).resolve("@anthropic-ai/sandbox-runtime"),
      ),
      "cli.js",
    );
    await realpath(srt);
  } catch {
    throw new Error(
      "The agent sandbox (@anthropic-ai/sandbox-runtime) is not installed: Claude was not started",
    );
  }
  const executable = await realpath(run.executable);
  const worktree = await realpath(run.cwd);
  const transcripts = path.join(
    run.configDir ?? path.join(os.homedir(), ".claude"),
    "projects",
    worktree.replace(/[^a-zA-Z0-9]/g, "-"),
  );
  await mkdir(transcripts, { recursive: true });
  // The settings stay beside the run's temporary folder, not in it: the run cannot edit them.
  const root = await realpath(await mkdtemp("/tmp/ocean-agent-"));
  const temp = path.join(root, "tmp");
  const settings = path.join(root, "settings.json");
  await mkdir(temp);
  await writeFile(
    settings,
    JSON.stringify(
      claudeSandboxSettings({
        worktree,
        temp,
        program: path.dirname(executable),
        transcripts,
        writable: run.writable,
        readDirectories: run.readDirectories,
      }),
    ),
    { mode: 0o600 },
  );
  return {
    executable,
    // srt hands this one on as the child's TMPDIR.
    env: { CLAUDE_CODE_TMPDIR: temp },
    wrap: (command, args) => ({
      command: process.execPath,
      args: [srt, "--settings", settings, command, ...args],
    }),
    close: () => rm(root, { recursive: true, force: true }),
  };
}
