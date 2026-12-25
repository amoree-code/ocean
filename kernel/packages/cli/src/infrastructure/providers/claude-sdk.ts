import { type ChildProcess, spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import type {
  HeadlessResult,
  RuntimeEvent,
} from "@ocean/core/domain/process-events.js";
import type { ProviderRequest } from "@ocean/core/domain/providers/provider.js";
import { tokenMeter } from "@ocean/work/runs/session-tokens.js";
import { DEFAULT_MAX_OUTPUT_BYTES } from "../process/cli-process.js";
import { ownsGroup, superviseProcess } from "../process/process-supervisor.js";
import { type ClaudeSandbox, openClaudeSandbox } from "./claude-sandbox.js";
import { resolveOriginalExecutable } from "./provider-registry.js";
import {
  READ_MODE_TOOLS,
  WRITE_MODE_TOOLS,
  worktreeWriteGuard,
} from "./worktree-write-guard.js";

// The plan's model, unless it leaves the client's own default ("provider-managed" or absent).
export function explicitModel(model: string | undefined): string | undefined {
  return model && model !== "provider-managed" ? model : undefined;
}

// A bare model call: SDK isolation with no user, project or local settings (so no CLAUDE.md, no
// hooks), no built-in tools, no MCP servers, one turn, and no transcript under
// ~/.claude/projects. Without cwd or model, so a prewarmed spare can take these as they are.
export function bareClaudeOptions(
  executable: string,
  systemPrompt: string,
  env?: Record<string, string>,
): Options {
  return {
    pathToClaudeCodeExecutable: executable,
    env: { ...process.env, ...env },
    systemPrompt,
    settingSources: [],
    tools: [],
    mcpServers: {},
    strictMcpConfig: true,
    maxTurns: 1,
    persistSession: false,
  };
}

// A Claude request as Claude Agent SDK options. The SDK turns them into Claude Code's own flags
// (--resume, --model, --permission-mode, --add-dir) and speaks its stream protocol, so Ocean no
// longer builds `claude -p` arguments or parses its output itself.
export function claudeSdkOptions(
  request: ProviderRequest,
  executable: string,
): Options {
  const model = explicitModel(request.model);
  if (request.bare)
    return {
      ...bareClaudeOptions(executable, request.bare.systemPrompt, request.env),
      cwd: path.resolve(request.cwd),
      ...(model ? { model } : {}),
    };
  return {
    // The user's own Claude Code, past Ocean's shims, never the SDK's bundled copy.
    pathToClaudeCodeExecutable: executable,
    cwd: path.resolve(request.cwd),
    // Built fresh for every run, as for every provider: the plan's variables over this process's.
    env: { ...process.env, ...request.env },
    // Claude Code's own system prompt, as `claude -p` has it. Left unset, the SDK sends an empty one.
    // Settings and CLAUDE.md need nothing: an unset settingSources loads every source, as the CLI does.
    systemPrompt: { type: "preset", preset: "claude_code" },
    ...(request.resumeId ? { resume: request.resumeId } : {}),
    ...(model ? { model } : {}),
    // Read-only is enforced with Claude Code's own controls, never only asked for in the prompt.
    // Fail closed: an explicit readOnly:false without a writeScope still stays in plan mode.
    ...(request.readOnly || (request.readOnly === false && !request.writeScope)
      ? { permissionMode: "plan", extraArgs: { restricted: null } }
      : {}),
    // Write mode: Ocean's guard decides every tool call; unlisted tools fall to it (default mode).
    ...(request.readOnly !== true && request.writeScope
      ? {
          permissionMode: "default",
          canUseTool: worktreeWriteGuard(request.writeScope),
          // An allow rule in the user's settings approves a call before the guard sees it, so
          // write mode loads no settings, offers only these built-in tools (no shell) and no MCP.
          settingSources: [],
          tools: [...WRITE_MODE_TOOLS],
          mcpServers: {},
          strictMcpConfig: true,
        }
      : {}),
    // A read-only lean run (the reviewer). A write-mode run is already lean, above.
    ...(request.lean && !request.writeScope
      ? {
          settingSources: [],
          tools: [...READ_MODE_TOOLS],
          mcpServers: {},
          strictMcpConfig: true,
        }
      : {}),
    ...(request.readDirectories?.length
      ? { additionalDirectories: request.readDirectories }
      : {}),
  };
}

function exited(child: ChildProcess): Promise<number | null> {
  if (child.exitCode !== null || child.signalCode !== null)
    return Promise.resolve(child.exitCode);
  return new Promise((resolve) => child.once("exit", resolve));
}

// One headless Claude turn through the Agent SDK, with the same contract as every CLI provider:
// Ocean spawns the process (so the session store gets its pid and its environment is the
// plan's), every SDK message becomes a `json` event, and the run's timeout (124) and output
// budget (125) end it exactly as they end any other provider, through the same supervisor.
export async function runClaudeSdk(
  request: ProviderRequest,
): Promise<HeadlessResult> {
  const executable = resolveOriginalExecutable("claude");
  if (!request.sandbox) return runClaude(request, executable);
  const sandbox = await openClaudeSandbox({
    executable,
    cwd: request.cwd,
    writable: request.readOnly !== true && Boolean(request.writeScope),
    readDirectories: request.readDirectories,
    configDir: request.env?.CLAUDE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR,
  });
  try {
    await renewSignIn(request, executable);
    return await runClaude(
      { ...request, env: { ...request.env, ...sandbox.env } },
      sandbox.executable,
      sandbox,
    );
  } finally {
    await sandbox.close();
  }
}

// A sign-in that expired overnight cannot be renewed inside the sandbox: the renewed one could not
// be saved to the keychain, which would sign the owner out. So one fixed question, with no tools and
// nothing from the task, runs outside it first and lets Claude renew the sign-in as usual.
async function renewSignIn(
  request: ProviderRequest,
  executable: string,
): Promise<void> {
  const answer = await runClaude(
    {
      provider: "claude",
      prompt: "Reply with: ok",
      cwd: os.tmpdir(),
      env: request.env,
      model: "haiku",
      timeoutMs: 60_000,
      bare: { systemPrompt: "Reply with: ok" },
    },
    executable,
  );
  if (answer.exitCode !== 0)
    throw new Error(
      `Claude did not answer the sign-in check, so the run was not started (exit ${answer.exitCode}): ${answer.stderr.trim().slice(-300)}`,
    );
}

async function runClaude(
  request: ProviderRequest,
  executable: string,
  sandbox?: ClaudeSandbox,
): Promise<HeadlessResult> {
  // The SDK loads only when Claude actually runs, not on every `ocean` command.
  const { query } = await import("@anthropic-ai/claude-agent-sdk");
  const abortController = new AbortController();
  const events: RuntimeEvent[] = [];
  let terminating = false;
  const supervision = superviseProcess({
    timeoutMs: request.timeoutMs ?? 60_000,
    maxOutputBytes: request.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
    onTerminate: () => {
      terminating = true;
      abortController.abort();
    },
    // JSON lines reach us as the SDK's messages; lines that are not JSON never do (a crash
    // notice, a plain-text warning), so keep those as text events, as the CLI runner does.
    onLine: (line) => {
      try {
        JSON.parse(line);
      } catch {
        const event: RuntimeEvent = { type: "text", data: line };
        events.push(event);
        request.onEvent?.(event);
      }
    },
  });
  let child: ChildProcess | undefined;
  let failure: string | undefined;
  let errorResult = false;
  let answered = false;
  let overTokens = false;
  const spent = tokenMeter();
  let code: number | null = null;
  try {
    const consumed = (async () => {
      const messages = query({
        prompt: request.prompt,
        options: {
          ...claudeSdkOptions(request, executable),
          abortController,
          spawnClaudeCodeProcess: (options) => {
            const { command, args } =
              sandbox?.wrap(options.command, options.args) ?? options;
            const spawned = spawn(command, args, {
              cwd: options.cwd,
              env: options.env,
              signal: options.signal,
              stdio: ["pipe", "pipe", "pipe"],
              detached: ownsGroup,
              windowsHide: true,
            });
            child = spawned;
            supervision.attach(spawned);
            if (spawned.pid) request.onSpawn?.(spawned.pid);
            return spawned;
          },
        },
      });
      for await (const message of messages) {
        if (terminating) break;
        const event: RuntimeEvent = { type: "json", data: message };
        events.push(event);
        request.onEvent?.(event);
        if (message.type === "result") {
          answered = true;
          if (message.is_error) errorResult = true;
        }
        // A finished turn (`result`) has nothing left to stop.
        if (
          request.maxTokens &&
          message.type !== "result" &&
          spent(message) > request.maxTokens
        ) {
          overTokens = true;
          supervision.exceedTokens();
          break;
        }
      }
    })().catch((error: unknown) => {
      failure = error instanceof Error ? error.message : String(error);
    });
    // After a forced stop the run no longer waits on the SDK, whose message stream may never
    // settle once its process and pipes are gone.
    await Promise.race([consumed, supervision.released]);
    if (!supervision.spawnError && child) code = await exited(child);
  } finally {
    supervision.finish();
  }
  if (supervision.spawnError && !supervision.timedOut)
    throw supervision.spawnError;
  supervision.flush();
  const stopped =
    supervision.timedOut || supervision.outputLimitExceeded || overTokens;
  return {
    exitCode:
      stopped || !child || code === null
        ? supervision.exitCode(child ? code : null)
        : code !== 0
          ? code
          : // The sandbox exits with 0 when it is stopped, so there only a result means finished.
            failure || errorResult || (sandbox && !answered)
            ? 1
            : 0,
    events,
    stderr:
      supervision.stderr +
      (stopped ? supervision.stopNote : failure ? `${failure}\n` : ""),
  };
}
