import { runObsidianMcpServer } from "@ocean/services/integrations/mcp/obsidian-server.js";
import {
  parseConflictSide,
  resolveConflict,
} from "@ocean/services/integrations/obsidian/conflict-log.js";
import {
  syncFolderTemplates,
  syncQuickAddChoices,
} from "@ocean/services/integrations/obsidian/folder-templates.js";
import {
  listInboxCandidates,
  promoteInboxNote,
} from "@ocean/services/integrations/obsidian/inbox-promotion.js";
import {
  connectObsidianVault,
  discoverObsidianVault,
  loadObsidianConnection,
} from "@ocean/services/integrations/obsidian/vault-discovery.js";
import {
  syncObsidianVault,
  watchObsidianVault,
} from "@ocean/services/integrations/obsidian/vault-sync.js";
import { writeObsidianNote } from "@ocean/services/integrations/obsidian/vault-writer.js";

export async function commandObsidian(): Promise<void> {
  const action = process.argv[3] ?? "discover";
  if (action === "mcp") await runObsidianMcpServer();
  else if (
    ![
      "connect",
      "discover",
      "sync",
      "templates",
      "watch",
      "inbox",
      "write",
      "conflicts",
    ].includes(action)
  ) {
    console.error(
      "Usage: ocean obsidian connect <vault-path> [--read-write]|discover|sync|templates [--yes]|watch|inbox|write|conflicts resolve <id> --keep=vault|ocean",
    );
    process.exitCode = 1;
  } else {
    try {
      if (action === "templates") {
        // T-314: Templater folder templates and QuickAdd choices generated from routing.json; a dry run
        // until --yes.
        const apply = process.argv.includes("--yes");
        const result = await syncFolderTemplates({ apply });
        const quickadd = await syncQuickAddChoices({ apply });
        console.log(JSON.stringify({ ...result, quickadd }, null, 2));
        if (!result.written)
          console.error(
            "Dry run: pass --yes to write the Templater and QuickAdd config.",
          );
        return;
      }
      if (action === "connect") {
        const vaultPath = process.argv[4];
        if (!vaultPath)
          throw new Error(
            "Usage: ocean obsidian connect <vault-path> [--read-write]",
          );
        const readWrite = process.argv.includes("--read-write");
        const mode = readWrite
          ? ("read-write" as const)
          : ("read-only" as const);
        const result = await connectObsidianVault(vaultPath, mode);
        const synced = await syncObsidianVault(await loadObsidianConnection());
        console.log(
          JSON.stringify(
            {
              connected: true,
              mode,
              vaultPath: result.vaultPath,
              noteCount: synced.noteCount,
              added: synced.added,
              changed: synced.changed,
              removed: synced.removed,
              issues: synced.issues,
            },
            null,
            2,
          ),
        );
      } else {
        const connection = await loadObsidianConnection();
        if (action === "conflicts") {
          if (process.argv[4] !== "resolve")
            throw new Error(
              "Usage: ocean obsidian conflicts resolve <id> --keep=vault|ocean",
            );
          const id = process.argv[5];
          const keepArg = process.argv.find((arg) => arg.startsWith("--keep="));
          const keep = keepArg?.slice("--keep=".length);
          if (!id || !keep || !parseConflictSide(keep))
            throw new Error(
              "Usage: ocean obsidian conflicts resolve <id> --keep=vault|ocean",
            );
          console.log(JSON.stringify(await resolveConflict(id, keep), null, 2));
        } else if (action === "write") {
          const relative = process.argv[4];
          const content = process.argv[5];
          const expectedSha256 = process.argv[6] ?? null;
          if (!relative || content === undefined)
            throw new Error(
              "Usage: ocean obsidian write <relative.md> <content> [expected-sha256] [--apply]",
            );
          console.log(
            JSON.stringify(
              await writeObsidianNote(
                connection,
                relative,
                content,
                expectedSha256 === "-" ? null : expectedSha256,
                process.argv.includes("--apply"),
              ),
              null,
              2,
            ),
          );
        } else if (action === "inbox") {
          const inboxAction = process.argv[4] ?? "list";
          if (inboxAction === "list")
            console.log(
              JSON.stringify(await listInboxCandidates(connection), null, 2),
            );
          else if (inboxAction === "promote") {
            const source = process.argv[5];
            const target = process.argv[6];
            if (!source || !target)
              throw new Error(
                "Usage: ocean obsidian inbox promote <source.md> <target-directory> [--apply]",
              );
            console.log(
              JSON.stringify(
                await promoteInboxNote(
                  connection,
                  source,
                  target,
                  process.argv.includes("--apply"),
                ),
                null,
                2,
              ),
            );
          } else
            throw new Error(
              "Usage: ocean obsidian inbox list|promote <source.md> <target-directory> [--apply]",
            );
        } else if (action === "discover")
          console.log(
            JSON.stringify(await discoverObsidianVault(connection), null, 2),
          );
        else if (action === "sync")
          console.log(
            JSON.stringify(await syncObsidianVault(connection), null, 2),
          );
        else {
          const controller = new AbortController();
          process.once("SIGINT", () => controller.abort());
          process.once("SIGTERM", () => controller.abort());
          await watchObsidianVault(connection, undefined, controller.signal);
        }
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  }
}
