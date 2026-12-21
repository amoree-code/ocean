import { spawn } from "node:child_process";

export type ClonePolicy = {
  // The one git transport the clone may use. A real adopt is "https"; a test clones a local
  // fixture with "file". Nothing else (ssh, git, ext) is ever allowed.
  protocol: "https" | "file";
  // Killed if git prints no progress for this long (a stalled connection)...
  stallMs: number;
  // ...or if it runs this long in all, however slowly it is going.
  timeoutMs: number;
};

export const defaultClonePolicy: ClonePolicy = {
  protocol: "https",
  stallMs: 60_000,
  timeoutMs: 1_800_000,
};

// The environment a clone runs in: a short allow-list, so no token or key in the shell reaches
// git, and no global or system git config (credential helpers, url rewrites, hooks paths) applies.
const PASS = [
  "PATH",
  "HOME",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "NO_PROXY",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
];

export function cloneEnvironment(
  policy: ClonePolicy,
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of PASS)
    if (source[name] !== undefined) env[name] = source[name];
  return {
    ...env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "true",
    GIT_LFS_SKIP_SMUDGE: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_ALLOW_PROTOCOL: policy.protocol,
  };
}

// The arguments of `git clone`, kept as a function so a test can assert what a clone is never
// allowed to do. Nothing in a repository runs because of these: no hooks (a global hooksPath
// would still fire post-checkout, so it is pointed at nothing and the template is empty), no
// submodules, no LFS filter, and symlinks are checked out as plain files so a link in the
// repository cannot point a later read at ~/.ssh.
export function cloneArguments(
  url: string,
  destination: string,
  policy: ClonePolicy,
): string[] {
  return [
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "core.symlinks=false",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "submodule.recurse=false",
    "-c",
    "protocol.allow=never",
    "-c",
    `protocol.${policy.protocol}.allow=always`,
    "-c",
    "filter.lfs.smudge=",
    "-c",
    "filter.lfs.process=",
    "-c",
    "filter.lfs.required=false",
    "clone",
    "--depth",
    "1",
    "--single-branch",
    "--no-tags",
    // Progress goes to stderr even when it is not a terminal; the stall timeout reads it.
    "--progress",
    "--no-recurse-submodules",
    "--template=",
    "--",
    url,
    destination,
  ];
}

function git(
  args: string[],
  policy: ClonePolicy,
  cwd?: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    // No shell: the arguments reach git as an array, so a URL or path is never parsed as a command.
    const child = spawn("git", args, {
      cwd,
      env: cloneEnvironment(policy),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      if (stdout.length < 65_536) stdout += chunk;
    });
    // Keep the tail of stderr: with --progress the error that matters comes last.
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-4096);
      armStall();
    });
    const kill = (reason: string) => {
      child.kill("SIGKILL");
      reject(new Error(reason));
    };
    let stall: NodeJS.Timeout;
    const armStall = () => {
      clearTimeout(stall);
      stall = setTimeout(
        () => kill(`git stalled: no progress for ${policy.stallMs / 1000}s`),
        policy.stallMs,
      );
    };
    armStall();
    const timer = setTimeout(
      () => kill(`git did not finish within ${policy.timeoutMs / 1000}s`),
      policy.timeoutMs,
    );
    child.on("error", (error) => {
      clearTimeout(timer);
      clearTimeout(stall);
      reject(
        (error as NodeJS.ErrnoException).code === "ENOENT"
          ? new Error("git is not installed or not on PATH")
          : error,
      );
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      clearTimeout(stall);
      resolve({ code, stdout, stderr });
    });
  });
}

// The last lines git said that are not download progress (progress ends in \r, not \n).
export function gitErrorText(stderr: string): string {
  return (
    stderr
      .split(/[\r\n]+/)
      .map((line) => line.trim())
      .filter(
        (line) =>
          line &&
          !/^(Receiving|Resolving|Counting|Compressing|remote: (Enumerating|Counting|Compressing|Total)|Cloning)/.test(
            line,
          ),
      )
      .slice(-3)
      .join(" ") || ""
  );
}

// Shallow-clones `url` into `destination` (which must not exist) and returns the commit it
// pinned. Runs no install, build or postinstall step: it fetches files and stops.
export async function safeClone(
  url: string,
  destination: string,
  policy: ClonePolicy = defaultClonePolicy,
): Promise<{ sha: string }> {
  const cloned = await git(cloneArguments(url, destination, policy), policy);
  if (cloned.code !== 0)
    throw new Error(
      `git clone failed: ${gitErrorText(cloned.stderr) || `exit ${cloned.code}`}`,
    );
  const head = await git(["rev-parse", "HEAD"], policy, destination);
  const sha = head.stdout.trim();
  if (head.code !== 0 || !/^[0-9a-f]{40}$/.test(sha))
    throw new Error("could not read the commit the clone pinned");
  return { sha };
}

// The commit a clone is at.
export async function readHeadSha(
  directory: string,
  policy: ClonePolicy = defaultClonePolicy,
): Promise<string> {
  const head = await git(["rev-parse", "HEAD"], policy, directory);
  const sha = head.stdout.trim();
  if (head.code !== 0 || !/^[0-9a-f]{40}$/.test(sha))
    throw new Error(`could not read the commit of ${directory}`);
  return sha;
}
