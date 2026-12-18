import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { atomicWrite, withFileLock } from "@ocean/core/shared/fs-utils.js";
import { oceanPath, SYSTEM_DIR } from "@ocean/core/shared/paths.js";

// The remote MCP server's two owner-only files. The config says whether it may answer at all
// (off until the owner turns it on; read on every request, so `off` is instant). The token store
// keeps a SHA-256 hash per token, never the token: it is shown once, when it is created.

export const REMOTE_DEFAULT_PORT = 8765;
export const TOKEN_DEFAULT_DAYS = 90;
export const TOKEN_MAX_DAYS = 365;
const DAY_MS = 86_400_000;

export type RemoteScope = "read" | "propose";

export type RemoteConfig = { enabled: boolean; port: number };

export type RemoteToken = {
  name: string;
  hash: string;
  scope: RemoteScope;
  createdAt: string;
  expiresAt: string;
};

// A name is also the ledger's client name (`remote/<name>`), so it fits the ledger's shape.
const TOKEN_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function remoteConfigFile(): string {
  return oceanPath(SYSTEM_DIR, "config", "mcp-remote.json");
}

export function remoteTokensFile(): string {
  return oceanPath(SYSTEM_DIR, "state", "mcp", "remote-tokens.json");
}

// Without a file, or with one that does not parse, remote is off: a damaged config never opens it.
export async function readRemoteConfig(): Promise<RemoteConfig> {
  try {
    const input = JSON.parse(
      await readFile(remoteConfigFile(), "utf8"),
    ) as Record<string, unknown>;
    const port = input.port;
    return {
      enabled: input.enabled === true,
      port:
        typeof port === "number" &&
        Number.isInteger(port) &&
        port >= 1024 &&
        port <= 65_535
          ? port
          : REMOTE_DEFAULT_PORT,
    };
  } catch {
    return { enabled: false, port: REMOTE_DEFAULT_PORT };
  }
}

export async function writeRemoteConfig(
  patch: Partial<RemoteConfig>,
): Promise<RemoteConfig> {
  const next = { ...(await readRemoteConfig()), ...patch };
  const file = remoteConfigFile();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await atomicWrite(file, `${JSON.stringify(next, null, 2)}\n`, 0o600);
  return next;
}

export async function readRemoteTokens(): Promise<RemoteToken[]> {
  try {
    const input = JSON.parse(await readFile(remoteTokensFile(), "utf8")) as {
      tokens?: unknown;
    };
    if (!Array.isArray(input.tokens)) return [];
    return input.tokens.filter(
      (entry): entry is RemoteToken =>
        typeof entry?.name === "string" &&
        typeof entry.hash === "string" &&
        (entry.scope === "read" || entry.scope === "propose") &&
        typeof entry.createdAt === "string" &&
        typeof entry.expiresAt === "string",
    );
  } catch {
    return [];
  }
}

async function mutateTokens<T>(
  change: (tokens: RemoteToken[]) => { tokens: RemoteToken[]; result: T },
): Promise<T> {
  const file = remoteTokensFile();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  return withFileLock(file, async () => {
    const { tokens, result } = change(await readRemoteTokens());
    await atomicWrite(file, `${JSON.stringify({ tokens }, null, 2)}\n`, 0o600);
    return result;
  });
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// The token is returned once and kept nowhere: only its hash is stored.
export async function createRemoteToken(options: {
  name: string;
  scope: RemoteScope;
  days?: number;
  now?: Date;
}): Promise<{ token: string; entry: RemoteToken }> {
  if (!TOKEN_NAME.test(options.name))
    throw new Error(
      "Token name: lowercase letters, digits and hyphens, 1-32 characters, starting with a letter or digit",
    );
  const days = options.days ?? TOKEN_DEFAULT_DAYS;
  if (!Number.isFinite(days) || days < 1 || days > TOKEN_MAX_DAYS)
    throw new Error(`Token lifetime: 1-${TOKEN_MAX_DAYS} days`);
  const now = options.now ?? new Date();
  const token = `ocr_${randomBytes(32).toString("base64url")}`;
  const entry: RemoteToken = {
    name: options.name,
    hash: hashToken(token),
    scope: options.scope,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + days * DAY_MS).toISOString(),
  };
  await mutateTokens((tokens) => {
    if (tokens.some((existing) => existing.name === entry.name))
      throw new Error(`A token named ${entry.name} exists; revoke it first`);
    return { tokens: [...tokens, entry], result: undefined };
  });
  return { token, entry };
}

export async function revokeRemoteToken(name: string): Promise<boolean> {
  return mutateTokens((tokens) => {
    const kept = tokens.filter((entry) => entry.name !== name);
    return { tokens: kept, result: kept.length !== tokens.length };
  });
}

export async function revokeAllRemoteTokens(): Promise<number> {
  return mutateTokens((tokens) => ({ tokens: [], result: tokens.length }));
}

// Constant-time against every stored hash, so timing says nothing about which one is near.
export async function verifyRemoteToken(
  presented: string,
  now = new Date(),
): Promise<RemoteToken | null> {
  if (presented.length < 20 || presented.length > 200) return null;
  const wanted = Buffer.from(hashToken(presented), "hex");
  let found: RemoteToken | null = null;
  for (const entry of await readRemoteTokens()) {
    const have = Buffer.from(entry.hash, "hex");
    if (have.length === wanted.length && timingSafeEqual(have, wanted))
      found = entry;
  }
  if (!found || Date.parse(found.expiresAt) <= now.getTime()) return null;
  return found;
}
