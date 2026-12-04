import type {
  Options,
  Query,
  SDKMessage,
  SpareProcess,
} from "@anthropic-ai/claude-agent-sdk";
import type { TokenUsage } from "@ocean/brain/memory/extraction-log.js";
import type { FailureReason } from "@ocean/brain/memory/extraction-retry.js";
import { failureReason } from "./session-facts-completer.js";

// The model side of a spoken turn (T-347 S7v D, speed). Two things make a turn slow, and this
// removes both:
// - Starting Claude Code (about 1 s): a spare process is prewarmed after each turn and claimed by
//   the next one. The talk options never change, so one spare serves every turn. It is dropped
//   after a quiet spell, and a turn that finds none, or whose claim is refused, runs cold.
// - Waiting for the run to end (about 2 s): after the answer Claude Code writes a turn summary
//   before its result. Talk has no tools and one turn, so the first whole assistant message is
//   the answer: it is taken there and the process is closed.

export type TalkAnswer =
  | { ok: true; text: string; usage?: TokenUsage }
  | { ok: false; reason: FailureReason };

export type TalkEngine = {
  turn(input: {
    prompt: string;
    cwd: string;
    model: string;
    timeoutMs: number;
    // The answer's text as it is written, piece by piece (needs `includePartialMessages`).
    onText?: (delta: string) => void;
  }): Promise<TalkAnswer>;
  close(): void;
};

export type TalkSdk = {
  query(params: { prompt: string; options: Options }): Query;
  prewarm(params: { options: Options }): Promise<SpareProcess>;
};

// How long a spare waits for the next turn: a voice session's pauses, not the whole day
// (a parked process holds about 250 MB).
export const SPARE_IDLE_MS = 10 * 60_000;

export function warmTalkEngine(input: {
  // Host-level options (executable, system prompt, isolation, environment), fixed for the spare.
  options: () => Options;
  sdk?: () => Promise<TalkSdk>;
  idleMs?: number;
}): TalkEngine {
  const load =
    input.sdk ??
    (() => import("@anthropic-ai/claude-agent-sdk") as Promise<TalkSdk>);
  const idleMs = input.idleMs ?? SPARE_IDLE_MS;
  let spare: Promise<SpareProcess | null> | null = null;
  let idle: NodeJS.Timeout | undefined;
  // An old Claude Code that cannot park a spare: stop trying for the life of the service.
  let unsupported = false;
  let closed = false;

  function drop(): void {
    const parked = spare;
    spare = null;
    clearTimeout(idle);
    parked?.then((s) => s?.close()).catch(() => {});
  }

  function refill(): void {
    if (closed || unsupported || spare) return;
    spare = load()
      .then((sdk) => sdk.prewarm({ options: input.options() }))
      .then((parked) => {
        // A spare can die while parked; its rejection is read at claim time, never unhandled.
        parked.claimed.catch(() => {});
        return parked;
      })
      .catch(() => {
        unsupported = true;
        spare = null;
        return null;
      });
    clearTimeout(idle);
    idle = setTimeout(drop, idleMs);
    idle.unref?.();
  }

  async function take(): Promise<SpareProcess | null> {
    const parked = spare;
    spare = null;
    clearTimeout(idle);
    return parked ? parked.catch(() => null) : null;
  }

  return {
    async turn({ prompt, cwd, model, timeoutMs, onText }) {
      const deadline = Date.now() + timeoutMs;
      const sdk = await load();
      const parked = await take();
      try {
        if (parked) {
          let q: Query | null = null;
          try {
            q = parked.claim({ prompt, options: { cwd, model } });
          } catch {
            // the spare exited or was closed: run cold
          }
          if (q) {
            // A refused claim never runs the prompt (its answer is a `not_claimed` error), so it
            // falls through to a cold run; `option_not_applied` runs without the model asked.
            const refused = parked.claimed.then(
              () => false,
              (e: Error) =>
                !String(e?.message).startsWith("option_not_applied"),
            );
            const answer = await firstAnswer(q, deadline, onText);
            if (answer.ok || answer.reason === "timeout" || !(await refused))
              return answer;
          }
        }
        const cold = sdk.query({
          prompt,
          options: { ...input.options(), cwd, model },
        });
        return await firstAnswer(cold, deadline, onText);
      } finally {
        refill();
      }
    },
    close() {
      closed = true;
      drop();
    },
  };
}

// The first whole answer from the model, then the process is closed (its turn summary and result
// are not needed). An error result or an end without text is a failure; so is the deadline.
// A refused claim runs no prompt, so `onText` never hears from a run that is then retried cold.
export async function firstAnswer(
  q: Query,
  deadline: number,
  onText?: (delta: string) => void,
): Promise<TalkAnswer> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<TalkAnswer>((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: false, reason: "timeout" }),
      Math.max(0, deadline - Date.now()),
    );
  });
  const seen: SDKMessage[] = [];
  const read = (async (): Promise<TalkAnswer> => {
    // next() by hand, not for-await: leaving a for-await calls the Query's return(), which waits
    // for the process to finish its turn (the summary this skips); close() below ends it at once.
    for (;;) {
      const step = await q.next();
      if (step.done) break;
      const message = step.value;
      if (message.type === "stream_event") {
        // Partial text is only passed on, never kept: the whole message follows.
        const delta = textDelta(message);
        if (delta && onText)
          try {
            onText(delta);
          } catch {
            // a listener's failure never stops the answer
          }
        continue;
      }
      seen.push(message);
      if (message.type === "assistant" && !message.parent_tool_use_id) {
        const text = assistantText(message.message);
        if (text) return { ok: true, text, ...usageOf(message.message) };
      }
      if (message.type === "result") {
        const text = "result" in message ? message.result : undefined;
        if (!message.is_error && typeof text === "string")
          return text.trim()
            ? { ok: true, text }
            : { ok: false, reason: "no-answer" };
        break;
      }
    }
    const events = seen.map((data) => ({ type: "json" as const, data }));
    return { ok: false, reason: failureReason(1, events) };
  })().catch(
    (): TalkAnswer => ({
      ok: false,
      reason: failureReason(
        1,
        seen.map((data) => ({ type: "json", data })),
      ),
    }),
  );
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
    try {
      q.close();
    } catch {
      // already gone
    }
  }
}

function textDelta(message: SDKMessage): string {
  if (message.type !== "stream_event" || message.parent_tool_use_id) return "";
  const event = message.event as {
    type?: string;
    delta?: { type?: string; text?: unknown };
  };
  return event.type === "content_block_delta" &&
    event.delta?.type === "text_delta" &&
    typeof event.delta.text === "string"
    ? event.delta.text
    : "";
}

function assistantText(message: unknown): string {
  const content = (message as { content?: unknown } | null)?.content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (block): block is { type: "text"; text: string } =>
        block?.type === "text" && typeof block.text === "string",
    )
    .map((block) => block.text)
    .join("")
    .trim();
}

function usageOf(message: unknown): { usage?: TokenUsage } {
  const reported = (message as { usage?: Record<string, unknown> } | null)
    ?.usage;
  if (!reported || typeof reported !== "object") return {};
  const n = (v: unknown) => (typeof v === "number" && v > 0 ? v : 0);
  return {
    usage: {
      input_tokens: n(reported.input_tokens),
      output_tokens: n(reported.output_tokens),
      cache_read_tokens: n(reported.cache_read_input_tokens),
      cache_write_tokens: n(reported.cache_creation_input_tokens),
    },
  };
}
