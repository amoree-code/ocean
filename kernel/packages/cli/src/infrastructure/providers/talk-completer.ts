import { mkdir } from "node:fs/promises";
import type { TokenUsage } from "@ocean/brain/memory/extraction-log.js";
import type { FailureReason } from "@ocean/brain/memory/extraction-retry.js";
import { oceanEnv, oceanPath, SYSTEM_DIR } from "@ocean/core/shared/paths.js";
import { resolveOriginalExecutable } from "./provider-registry.js";
import { runProvider } from "./providers.js";
import {
  failureReason,
  finalText,
  identityEnv,
  tokenUsage,
} from "./session-facts-completer.js";

// Talking with the companion (T-347 S7v talk): one short spoken turn. A bare model call, the
// same isolation as fact capture: no tools, no MCP, no settings or hooks, one turn, no
// transcript kept by the client. It cannot change anything, so it needs no approval; anything
// that would act comes back as `action` (with `risky`), which the companion sends through the
// approval flow (`POST /ask`): a spoken yes for a safe one, the held Approve for a risky one. A fast model by default; OCEAN_TALK_MODEL overrides it.

const DEFAULT_MODEL = "haiku";
const TIMEOUT_MS = 60_000;
export const TALK_TEXT_MAX = 2000;
export const TALK_HISTORY_MAX = 12;

export const TALK_SYSTEM_PROMPT = [
  "You are Ocean, the owner's personal assistant, talking with him by voice through a small floating eye on his Mac.",
  "Your answer is spoken aloud, so: one to three short sentences, plain words, no markdown, no lists, no code, no links, no emoji.",
  "Answer in the language he used. When he speaks Arabic, answer in Iraqi Arabic dialect, not Modern Standard Arabic.",
  "You know only this conversation and, when given, a read-only snapshot of his work (open tasks, what waits for his approval, runs going now). Never invent his name or any fact about his work; if neither tells you, say so.",
  "Answer questions about his tasks, his approval queue and running work straight from the snapshot, with no action: name the few that matter most, by title rather than id, and say how many there are in total.",
  "His words come from speech recognition and may be wrong. If you cannot tell what he means, say so briefly and ask him to say it again; never guess wildly.",
  "You cannot look things up or change anything yourself in this turn, but an agent can do it for him once he agrees. Never say you cannot do something an agent could do: files, his tasks and notes, the web, code, messages.",
  "When he asks for something an agent would do, set action to a clear one-line instruction for the agent, in English, and in say tell him in a few words what you will do and ask whether to go ahead (for example: I'll read that task's notes and summarise them, shall I?). He answers yes or no by voice.",
  "Set risky to true when the action deletes or overwrites anything, sends or posts to anyone, spends money, pushes code, or cannot be undone; otherwise false. A risky action is approved by hand, so then say he needs to press Approve instead of asking.",
  "When he only talks or asks something you can answer from the conversation, action is null.",
  'Reply with JSON only: {"say": "<what to speak>", "action": "<instruction>" or null, "risky": true or false}.',
].join("\n");

export type TalkTurn = { role: "user" | "ocean"; text: string };

export type TalkReply =
  | {
      ok: true;
      say: string;
      action: string | null;
      risky: boolean;
      usage?: TokenUsage;
    }
  | { ok: false; reason: FailureReason | "unavailable" };

export type Talk = (input: {
  text: string;
  history: TalkTurn[];
  digest?: string | null;
}) => Promise<TalkReply>;

// The work snapshot, the conversation so far and the new line, as one prompt (the call keeps no
// session).
export function talkPrompt(
  history: TalkTurn[],
  text: string,
  digest?: string | null,
): string {
  const lines = history
    .slice(-TALK_HISTORY_MAX)
    .map((t) => `${t.role === "user" ? "Owner" : "Ocean"}: ${t.text}`);
  return [
    digest ? `His work right now (read-only snapshot):\n${digest}\n` : "",
    lines.length ? `Conversation so far:\n${lines.join("\n")}\n` : "",
    `Owner: ${text}`,
  ].join("\n");
}

// The model's JSON, or its plain text when it ignored the format (still worth saying).
export function parseTalk(
  answer: string,
): { say: string; action: string | null; risky: boolean } | null {
  const raw = answer.trim();
  const json = raw.match(/\{[\s\S]*\}/)?.[0];
  if (json) {
    try {
      const data = JSON.parse(json) as {
        say?: unknown;
        action?: unknown;
        risky?: unknown;
      };
      if (typeof data.say === "string" && data.say.trim()) {
        const action =
          typeof data.action === "string" && data.action.trim()
            ? data.action.trim()
            : null;
        // Unsure counts as risky: only an explicit false lets a spoken yes run it.
        return {
          say: data.say.trim(),
          action,
          risky: !!action && data.risky !== false,
        };
      }
    } catch {
      // fall through to plain text
    }
  }
  const plain = raw.replace(/```[a-z]*|```/g, "").trim();
  return plain ? { say: plain, action: null, risky: false } : null;
}

export function talkCompleter(run: typeof runProvider = runProvider): Talk {
  return async ({ text, history, digest }) => {
    try {
      resolveOriginalExecutable("claude");
    } catch {
      return { ok: false, reason: "unavailable" };
    }
    const cwd = oceanPath(SYSTEM_DIR, "state", "talk");
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    const result = await run({
      provider: "claude",
      prompt: talkPrompt(history, text, digest),
      cwd,
      readOnly: true,
      bare: { systemPrompt: TALK_SYSTEM_PROMPT },
      model: oceanEnv("TALK_MODEL") ?? DEFAULT_MODEL,
      timeoutMs: TIMEOUT_MS,
      env: identityEnv(),
    });
    const answer = result.exitCode === 0 ? finalText(result.events) : null;
    const parsed = answer ? parseTalk(answer) : null;
    if (!parsed)
      return {
        ok: false,
        reason: failureReason(result.exitCode, result.events, result.stderr),
      };
    const usage = tokenUsage(result.events) ?? undefined;
    return { ok: true, ...parsed, ...(usage ? { usage } : {}) };
  };
}
