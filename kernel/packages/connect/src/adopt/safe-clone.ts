import { spawn } from "node:child_process";

export type ClonePolicy = {
  // The one git transport the clone may use. A real adopt is "https"; a test clones a local
  // fixture with "file". Nothing else (ssh, git, ext) is ever allowed.
  protocol: "https" | "file";
  timeoutMs: number;
};

export const defaultClonePolicy: ClonePolicy = {
  protocol: "https",
  timeoutMs: 300_000,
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
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 65_536) stderr += chunk;
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(
        new Error(`git did not finish within ${policy.timeoutMs / 1000}s`),
      );
    }, policy.timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(
        (error as NodeJS.ErrnoException).code === "ENOENT"
          ? new Error("git is not installed or not on PATH")
          : error,
      );
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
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
      `git clone failed: ${cloned.stderr.trim().split("\n").slice(-3).join(" ") || `exit ${cloned.code}`}`,
    );
  const head = await git(["rev-parse", "HEAD"], policy, destination);
  const sha = head.stdout.trim();
  if (head.code !== 0 || !/^[0-9a-f]{40}$/.test(sha))
    throw new Error("could not read the commit the clone pinned");
  return { sha };
}
