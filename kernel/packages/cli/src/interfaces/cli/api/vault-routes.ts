import {
  listVault,
  readVaultFile,
  VAULT_FILE_MAX,
  vaultBacklinks,
  writeVaultFile,
} from "@ocean/brain/vault/vault-files.js";
import { MemoryContractError } from "@ocean/core/domain/mcp/memory-contract.js";
import type { ApiRoute } from "@ocean/services/api/server.js";

// The vault (T-355): list, open, create and save the owner's notes, for the app's Files page.

const STATUS: Record<string, number> = {
  MISSING: 404,
  CONFLICT: 409,
  EXISTS: 409,
  TOO_LARGE: 413,
};

async function vault(work: () => Promise<unknown>) {
  try {
    return { status: 200, body: await work() };
  } catch (error) {
    if (!(error instanceof MemoryContractError)) throw error;
    return {
      status: STATUS[error.code] ?? 400,
      body: { error: error.message },
    };
  }
}

export function vaultRoutes(): ApiRoute[] {
  return [
    {
      method: "GET",
      path: "/vault",
      scope: "read",
      handler: ({ query }) => vault(() => listVault(query.get("dir") ?? "")),
    },
    {
      method: "GET",
      path: "/vault/file",
      scope: "read",
      handler: ({ query }) =>
        vault(() => readVaultFile(query.get("path") ?? "")),
    },
    {
      method: "GET",
      path: "/vault/links",
      scope: "read",
      handler: ({ query }) =>
        vault(() => vaultBacklinks(query.get("path") ?? "")),
    },
    {
      method: "POST",
      path: "/vault/file",
      scope: "act",
      // A note is longer than any other request; JSON escaping can double it.
      maxBodyBytes: VAULT_FILE_MAX * 2 + 4_000,
      handler: ({ body }) =>
        vault(async () => {
          const { path, content, expectedHash } = (body ?? {}) as Record<
            string,
            unknown
          >;
          if (
            typeof path !== "string" ||
            typeof content !== "string" ||
            typeof expectedHash !== "string"
          )
            throw new MemoryContractError(
              "INVALID",
              "path, content and expectedHash are needed",
            );
          return writeVaultFile({
            path,
            content,
            expectedHash,
            source: "companion",
          });
        }),
    },
  ];
}
