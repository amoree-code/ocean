import { spawn } from "node:child_process";
import { recordMisses } from "@ocean/connect/connectors/connector-misses.js";
import {
  profileCatalog,
  sessionProfile,
} from "@ocean/core/profiles/session-profile.js";
import { resolveProject } from "@ocean/core/shared/project-resolution.js";
import {
  type ClaudeSessionEndPayload,
  claudeSessionEndHook,
  isSessionEndClient,
  payloadCwd,
  SESSION_END_CLIENTS,
  type SessionEndClient,
  TRANSCRIPT_CLIENTS,
} from "@ocean/work/sessions/hooks/session-end-hook.js";
import {
  isSessionStartClient,
  readBoundedStdin,
  SESSION_START_CLIENTS,
  sessionStartHookForClient,
} from "@ocean/work/sessions/hooks/session-start-hook.js";
import {
  PROMPT_HOOK_CLIENTS,
  skillRouterHook,
} from "../../../application/integrations/skill-router.js";
import { defaultSessionStoreFactory } from "../../../composition/runtime.js";
import {
  startBackgroundPull,
  startBackgroundRhythm,
  startBackgroundTaskSync,
} from "../../../infrastructure/process/service.js";
import {
  captureTranscripts,
  insideFactsCall,
  runSessionFactsCommand,
  startOverdueCapture,
  startSessionFacts,
} from "../session-facts-command.js";

// Connector calls that failed for want of a sign-in, kept so the app can offer to connect
// (T-351). Best effort: it never fails the hook.
async function noteConnectorMisses(
  payload: ClaudeSessionEndPayload,
  client: SessionEndClient,
): Promise<void> {
  if (!payload.transcript_path || !TRANSCRIPT_CLIENTS.includes(client)) return;
  const cwd = payloadCwd(payload);
  await recordMisses(payload.transcript_path, async () => {
    const project = await resolveProject(cwd).catch(() => undefined);
    const session = await sessionProfile({
      projectId: project?.status === "bound" ? project.projectId : undefined,
      cwd,
      catalog: await profileCatalog(),
    });
    return session.primary;
  }).catch(() => 0);
}

// `--repair` (the hook entries `ocean clients` writes, T-296): `client sync` in the background,
// as the Claude Code bootstrap script does; it never delays or fails the session.
function startBackgroundSync(): void {
  try {
    spawn(process.execPath, [process.argv[1], "client", "sync"], {
      detached: true,
      stdio: "ignore",
    })
      .on("error", () => {})
      .unref();
  } catch {
    // no repair this time; the next session start tries again
  }
}

export async function commandHook(): Promise<void> {
  const action = process.argv[3] ?? "";
  // The model call fact capture makes is a client session too: its hooks do nothing (T-313).
  if (insideFactsCall()) return;
  if (action === "session-facts") {
    await runSessionFactsCommand(process.argv.slice(4));
    return;
  }
  if (action === "transcripts") {
    console.log(JSON.stringify(await captureTranscripts(), null, 2));
    return;
  }
  if (action === "pre-compact") {
    // Claude Code's PreCompact: capture the turns about to be compacted, in the background.
    try {
      const raw = await readBoundedStdin();
      const payload = raw.trim() ? JSON.parse(raw) : {};
      await startSessionFacts(payload, "claude");
      await noteConnectorMisses(payload, "claude");
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
    return;
  }
  if (action === "prompt") {
    // Per-prompt skill router (T-325): names the skill the message calls for, or prints nothing.
    // A failure is silent and exits 0, so a broken index never blocks the owner's prompt.
    const flags = process.argv.slice(4);
    const inline = flags.find((arg) => arg.startsWith("--client="));
    const clientIndex = flags.indexOf("--client");
    const client = inline
      ? inline.slice("--client=".length)
      : clientIndex >= 0
        ? (flags[clientIndex + 1] ?? "")
        : "claude";
    if (!PROMPT_HOOK_CLIENTS.includes(client)) {
      console.error(promptUsage);
      process.exitCode = 1;
      return;
    }
    try {
      const raw = await readBoundedStdin();
      const parsed: unknown = raw.trim() ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const output = await skillRouterHook(
          parsed as Record<string, unknown>,
          client,
        );
        if (output) console.log(JSON.stringify(output));
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
    }
    return;
  }
  if (action === "session-start") {
    const flags = process.argv.slice(4);
    if (flags.includes("--repair")) startBackgroundSync();
    startBackgroundPull();
    startBackgroundRhythm();
    startBackgroundTaskSync();
    await startOverdueCapture().catch(() => {});
    const inline = flags.find((arg) => arg.startsWith("--client="));
    const clientIndex = flags.indexOf("--client");
    const client = inline
      ? inline.slice("--client=".length)
      : clientIndex >= 0
        ? (flags[clientIndex + 1] ?? "")
        : "claude";
    if (!isSessionStartClient(client)) {
      console.error(sessionStartUsage);
      process.exitCode = 1;
      return;
    }
    try {
      const raw = await readBoundedStdin();
      const parsed: unknown = raw.trim() ? JSON.parse(raw) : {};
      const payload =
        parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? parsed
          : {};
      console.log(
        JSON.stringify(await sessionStartHookForClient(client, payload)),
      );
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  } else if (action === "session-end") {
    const flags = process.argv.slice(4);
    const inline = flags.find((arg) => arg.startsWith("--client="));
    const clientIndex = flags.indexOf("--client");
    const client = inline
      ? inline.slice("--client=".length)
      : clientIndex >= 0
        ? (flags[clientIndex + 1] ?? "")
        : "claude";
    if (!isSessionEndClient(client)) {
      console.error(sessionEndUsage);
      process.exitCode = 1;
      return;
    }
    try {
      const raw = await readBoundedStdin();
      const payload = raw.trim() ? JSON.parse(raw) : {};
      await claudeSessionEndHook(payload, defaultSessionStoreFactory, client);
      await startSessionFacts(payload, client);
      await noteConnectorMisses(payload, client);
      // The day's account picks up the session just closed (T-314), in the background.
      startBackgroundRhythm();
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  } else {
    console.error(
      `${sessionStartUsage}|${sessionEndUsage.slice("Usage: ocean hook ".length)}`,
    );
    process.exitCode = 1;
  }
}

const promptUsage = `Usage: ocean hook prompt [--client ${PROMPT_HOOK_CLIENTS.join("|")}] (reads a hook payload from stdin)`;

const sessionEndUsage = `Usage: ocean hook session-end [--client ${SESSION_END_CLIENTS.join("|")}] (reads a hook payload from stdin)`;

const sessionStartUsage = `Usage: ocean hook session-start [--client ${SESSION_START_CLIENTS.join("|")}] [--repair]|pre-compact (reads a hook payload from stdin)|session-facts --client claude|codex --session <id> --transcript <path>|transcripts`;
