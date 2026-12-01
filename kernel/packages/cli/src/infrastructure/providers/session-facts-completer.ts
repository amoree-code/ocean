import { mkdir } from "node:fs/promises";
import os from "node:os";
import type { TokenUsage } from "@ocean/brain/memory/extraction-log.js";
import type { FailureReason } from "@ocean/brain/memory/extraction-retry.js";
import type { CompleteText } from "@ocean/brain/sessions-capture/session-facts.js";
import type { RuntimeEvent } from "@ocean/core/domain/process/process-events.js";
import type { HeadlessProvider } from "@ocean/core/domain/providers/provider.js";
import {
  oceanEnv,
  oceanEnvPair,
  oceanPath,
  SYSTEM_DIR,
} from "@ocean/core/shared/paths.js";
import type { SessionEndClient } from "@ocean/work/sessions/hooks/session-end-hook.js";
import { resolveOriginalExecutable } from "./provider-registry.js";
import { runProvider } from "./providers.js";

// The model call behind session fact capture (T-313), through the provider layer: the client
// whose session it was runs it, so whoever uses only Codex gets capture too and no other CLI is
// required. Read-only, in a folder of its own (no project context to load), with a cheap model
// where the client has a known one. OCEAN_SESSION_FACTS_MODEL overrides it.
// Sonnet, not Haiku (T-329 phase 2): free triage already drops the trivial chats, each chat is
// read once it is closed, and the extraction has to tell a confirmed decision from an assistant
// guess, which the smaller model got wrong.

// The env flag the spawned call carries: its own hooks see it and do nothing, so the capture
// call is never recorded as a session, and never captures from itself.
export const FACTS_CALL_ENV = "FACTS_CALL";

const DEFAULT_MODEL: Partial<Record<HeadlessProvider, string>> = {
  claude: "sonnet",
};

const PROVIDER: Partial<Record<SessionEndClient, HeadlessProvider>> = {
  claude: "claude",
  codex: "codex",
};

const TIMEOUT_MS = 180_000;

// The whole task is in the prompt; the system prompt only keeps the answer machine-readable.
const FACTS_SYSTEM_PROMPT =
  "You extract durable facts from a conversation transcript. Follow the instructions in the message exactly and answer with JSON only.";

// The model's final answer: the Claude SDK's `result` message, or Codex's last agent message
// (`codex exec --json`); otherwise the plain text the client printed.
export function finalText(events: RuntimeEvent[]): string | null {
  let answer: string | null = null;
  const texts: string[] = [];
  for (const event of events) {
    if (event.type === "text") {
      if (typeof event.data === "string") texts.push(event.data);
      continue;
    }
    const data = event.data as Record<string, unknown> | null;
    if (!data || typeof data !== "object") continue;
    if (data.type === "result" && typeof data.result === "string")
      answer = data.result;
    const item = data.item as Record<string, unknown> | undefined;
    if (
      data.type === "item.completed" &&
      item?.type === "agent_message" &&
      typeof item.text === "string"
    )
      answer = item.text;
  }
  return answer ?? (texts.length ? texts.join("\n") : null);
}

const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

// The tokens a call reported (T-340): the Claude SDK's `result` message carries `usage` with
// cache reads and writes apart; Codex's `turn.completed` carries `usage` with cached input
// counted inside input. Null when no event reported any.
export function tokenUsage(events: RuntimeEvent[]): TokenUsage | null {
  let usage: TokenUsage | null = null;
  for (const event of events) {
    const data = event.data as Record<string, unknown> | null;
    if (!data || typeof data !== "object") continue;
    const reported = data.usage as Record<string, unknown> | undefined;
    if (!reported || typeof reported !== "object") continue;
    if (data.type === "result")
      usage = {
        input_tokens: count(reported.input_tokens),
        output_tokens: count(reported.output_tokens),
        cache_read_tokens: count(reported.cache_read_input_tokens),
        cache_write_tokens: count(reported.cache_creation_input_tokens),
      };
    else if (data.type === "turn.completed") {
      const cached = count(reported.cached_input_tokens);
      usage = {
        input_tokens: Math.max(0, count(reported.input_tokens) - cached),
        output_tokens: count(reported.output_tokens),
        cache_read_tokens: cached,
        cache_write_tokens: 0,
      };
    }
  }
  return usage;
}

const AUTH_FAILURE =
  /not logged in|please run \/login|invalid api key|authentication|unauthori[sz]ed|oauth token/i;

// Why a call that gave no answer gave none: a sign-in failure shows in the client's own text,
// a timeout is the supervisor's exit code 124.
export function failureReason(
  exitCode: number,
  events: RuntimeEvent[],
  stderr = "",
): FailureReason {
  if (exitCode === 124) return "timeout";
  const text = [
    stderr,
    ...events.map((event) =>
      typeof event.data === "string" ? event.data : JSON.stringify(event.data),
    ),
  ].join("\n");
  if (AUTH_FAILURE.test(text)) return "auth";
  return exitCode === 0 ? "no-answer" : "exit";
}

// The identity a macOS keychain lookup needs. A job started by launchd or a hook can reach this
// call without USER or LOGNAME, and Claude Code then reports "Not logged in" although the owner
// is signed in; naming them explicitly makes the call independent of how it was started.
function identityEnv(): Record<string, string> {
  const user = os.userInfo().username;
  return { USER: user, LOGNAME: user, HOME: os.homedir() };
}

export function sessionFactsCompleter(
  client: SessionEndClient,
  run: typeof runProvider = runProvider,
): CompleteText | null {
  const provider = PROVIDER[client];
  if (!provider) return null;
  try {
    resolveOriginalExecutable(provider);
  } catch {
    return null;
  }
  const model = oceanEnv("SESSION_FACTS_MODEL") ?? DEFAULT_MODEL[provider];
  const complete: CompleteText = async (prompt) => {
    const cwd = oceanPath(SYSTEM_DIR, "state", "memory", "extract");
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    complete.lastFailure = undefined;
    complete.lastUsage = undefined;
    const result = await run({
      provider,
      prompt,
      cwd,
      readOnly: true,
      bare: { systemPrompt: FACTS_SYSTEM_PROMPT },
      model,
      timeoutMs: TIMEOUT_MS,
      env: { ...identityEnv(), ...oceanEnvPair(FACTS_CALL_ENV, "1") },
    });
    const usage = tokenUsage(result.events);
    if (usage) complete.lastUsage = usage;
    let answer = result.exitCode === 0 ? finalText(result.events) : null;
    // The client's own sign-in notice is plain text, never the JSON asked for.
    if (
      answer !== null &&
      !answer.trimStart().startsWith("{") &&
      AUTH_FAILURE.test(answer.slice(0, 200))
    )
      answer = null;
    if (answer === null)
      complete.lastFailure = failureReason(
        result.exitCode,
        result.events,
        result.stderr,
      );
    return answer;
  };
  // Without a model of its own the client's default answers; the record says which client.
  complete.model = model ?? `${provider} default`;
  return complete;
}
