import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { atomicWrite } from "@ocean/core/shared/fs-utils.js";
import { oceanEnv, oceanPath, SYSTEM_DIR } from "@ocean/core/shared/paths.js";

// Where the local API's token lives (T-344, 3d): the OS keychain when there is one, a 0600 file
// under bridge/state when there is not. The token is never printed by the service or logged;
// `OCEAN_API_TOKEN` overrides both (and may carry scopes, see services/api/auth).

const SERVICE = "ocean-api";
const ACCOUNT = "ocean";
const run = promisify(execFile);
// A keychain that waits on a prompt must not stall the service: give up and use the file.
const KEYCHAIN_TIMEOUT_MS = 5_000;

export type Keychain = {
  get(): Promise<string | null>;
  set(token: string): Promise<boolean>;
};

const darwinKeychain: Keychain = {
  async get() {
    try {
      const { stdout } = await run(
        "security",
        ["find-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-w"],
        { timeout: KEYCHAIN_TIMEOUT_MS },
      );
      return stdout.trim() || null;
    } catch {
      return null;
    }
  },
  async set(token) {
    try {
      await run(
        "security",
        [
          "add-generic-password",
          "-U",
          "-s",
          SERVICE,
          "-a",
          ACCOUNT,
          "-w",
          token,
        ],
        { timeout: KEYCHAIN_TIMEOUT_MS },
      );
      return true;
    } catch {
      return false;
    }
  },
};

// libsecret: the secret goes in on stdin, never on the command line.
const linuxKeychain: Keychain = {
  async get() {
    try {
      const { stdout } = await run(
        "secret-tool",
        ["lookup", "service", SERVICE, "account", ACCOUNT],
        { timeout: KEYCHAIN_TIMEOUT_MS },
      );
      return stdout.trim() || null;
    } catch {
      return null;
    }
  },
  set: (token) =>
    new Promise((resolve) => {
      const child = spawn(
        "secret-tool",
        [
          "store",
          "--label=Ocean local API",
          "service",
          SERVICE,
          "account",
          ACCOUNT,
        ],
        { stdio: ["pipe", "ignore", "ignore"], timeout: KEYCHAIN_TIMEOUT_MS },
      );
      child.on("error", () => resolve(false));
      child.on("close", (code) => resolve(code === 0));
      child.stdin.end(token);
    }),
};

function platformKeychain(): Keychain | null {
  if (process.platform === "darwin") return darwinKeychain;
  if (process.platform === "linux") return linuxKeychain;
  return null;
}

const tokenFile = () => oceanPath(SYSTEM_DIR, "state", "api-token");

export type StoredToken = {
  token: string;
  source: "env" | "keychain" | "file";
};

// The token the API checks: from the environment, else the keychain, else the 0600 file; the
// first time, a new random one is made and stored where it can be (keychain first).
export async function apiToken(
  keychain: Keychain | null = platformKeychain(),
): Promise<StoredToken> {
  const fromEnv = oceanEnv("API_TOKEN");
  if (fromEnv) return { token: fromEnv, source: "env" };
  const kept = await keychain?.get();
  if (kept) return { token: kept, source: "keychain" };
  const file = await readFile(tokenFile(), "utf8").then(
    (text) => text.trim() || null,
    () => null,
  );
  if (file) return { token: file, source: "file" };
  const token = randomBytes(32).toString("hex");
  if (await keychain?.set(token)) return { token, source: "keychain" };
  await mkdir(path.dirname(tokenFile()), { recursive: true });
  await writeFile(tokenFile(), `${token}\n`, { mode: 0o600 });
  await chmod(tokenFile(), 0o600);
  return { token, source: "file" };
}

// Where a client finds the running server. Never holds the token.
type ApiDiscovery = { port: number; pid: number; startedAt: string };

const discoveryFile = () => oceanPath(SYSTEM_DIR, "state", "api.json");

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

// The running server's address, or null when none is (a stale file from a dead process is none).
export async function readApiDiscovery(): Promise<ApiDiscovery | null> {
  try {
    const found = JSON.parse(
      await readFile(discoveryFile(), "utf8"),
    ) as ApiDiscovery;
    return alive(found.pid) ? found : null;
  } catch {
    return null;
  }
}

export async function writeApiDiscovery(port: number): Promise<void> {
  await mkdir(path.dirname(discoveryFile()), { recursive: true });
  await atomicWrite(
    discoveryFile(),
    `${JSON.stringify({ port, pid: process.pid, startedAt: new Date().toISOString() }, null, 2)}\n`,
  );
}

// Only the process that wrote the file removes it.
export async function clearApiDiscovery(): Promise<void> {
  try {
    const found = JSON.parse(
      await readFile(discoveryFile(), "utf8"),
    ) as ApiDiscovery;
    if (found.pid === process.pid) await unlink(discoveryFile());
  } catch {
    // nothing to clear
  }
}
