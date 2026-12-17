// A provider's final `result` line (Claude's stream-json) carries the session's usage; the sum
// of input, cache and output tokens, or null when no event reports any.
export function sessionTokens(
  events: Array<{ type: string; data: string }>,
): number | null {
  let total: number | null = null;
  for (const event of events) {
    if (event.type !== "json" || !event.data.includes('"usage"')) continue;
    let parsed: { type?: string; usage?: Record<string, unknown> };
    try {
      parsed = JSON.parse(event.data);
    } catch {
      continue;
    }
    if (parsed.type !== "result" || !parsed.usage) continue;
    const sum = usageTokens(parsed.usage);
    // A zero-usage result (a synthetic or refused turn) is not a report.
    if (sum > 0) total = (total ?? 0) + sum;
  }
  return total;
}

function usageTokens(usage: Record<string, unknown>): number {
  return [
    "input_tokens",
    "cache_creation_input_tokens",
    "cache_read_input_tokens",
    "output_tokens",
  ].reduce((acc, key) => acc + (Number(usage[key]) || 0), 0);
}

// What a call costs, in input tokens. Every API call re-reads the whole context from the cache, so
// a run of ten turns "reads" ten times its context; counted one for one that is ~97% of a small
// task's total and says nothing about its price. Claude's prices relative to an input token: a
// cache read a tenth, a cache write a quarter more, an output token five times.
const COST_WEIGHT: Record<string, number> = {
  input_tokens: 1,
  cache_creation_input_tokens: 1.25,
  cache_read_input_tokens: 0.1,
  output_tokens: 5,
};

function usageCost(usage: Record<string, unknown>): number {
  return Math.round(
    Object.entries(COST_WEIGHT).reduce(
      (acc, [key, weight]) => acc + weight * (Number(usage[key]) || 0),
      0,
    ),
  );
}

// Running cost of a run still in progress, from Claude's `assistant` messages (see COST_WEIGHT).
// One API message can arrive as several of them with the same id, so each id counts once.
export function tokenMeter(): (message: unknown) => number {
  const byMessage = new Map<string, number>();
  let total = 0;
  return (message) => {
    const { type, message: body } = (message ?? {}) as {
      type?: string;
      message?: { id?: string; usage?: Record<string, unknown> };
    };
    if (type === "assistant" && body?.id && body.usage) {
      const next = usageCost(body.usage);
      total += next - (byMessage.get(body.id) ?? 0);
      byMessage.set(body.id, next);
    }
    return total;
  };
}

// What a run cost, weighted (see COST_WEIGHT): its final report, or the running total when it was
// stopped before one. Budgets are in this unit; `sessionTokens` stays the raw count.
export function spentTokens(
  events: Array<{ type: string; data: string }>,
): number {
  let reported: number | null = null;
  for (const event of events) {
    if (event.type !== "json" || !event.data.includes('"usage"')) continue;
    try {
      const parsed = JSON.parse(event.data) as {
        type?: string;
        usage?: Record<string, unknown>;
      };
      if (parsed.type !== "result" || !parsed.usage) continue;
      const cost = usageCost(parsed.usage);
      if (cost > 0) reported = (reported ?? 0) + cost;
    } catch {
      // A truncated or non-JSON event carries no usage.
    }
  }
  if (reported !== null) return reported;
  const meter = tokenMeter();
  let total = 0;
  for (const event of events) {
    if (event.type !== "json") continue;
    try {
      total = meter(JSON.parse(event.data));
    } catch {
      // A truncated or non-JSON event carries no usage.
    }
  }
  return total;
}
