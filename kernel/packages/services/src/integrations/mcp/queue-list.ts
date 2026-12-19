import { listQueue } from "@ocean/work/runs/decision/ledger.js";
import { openSessionStoreReadOnly } from "@ocean/work/sessions/session-store.js";

// `ocean_queue_list` (T-341 phase 10, option A "see, don't decide"): what waits on the owner in
// the approvals queue, read-only, so a phone can answer "what is waiting?". It has no approve or
// reject twin: deciding stays on the Mac. Only what the owner needs to recognise an item is
// returned; the grant inputs (identifier, session, undo plan) stay in the ledger.

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_TARGET_CHARS = 160;

type QueueListItem = {
  id: string;
  op: string;
  target: string;
  profile: string;
  reasons: string[];
  confidence: number;
  queuedAt: string;
};

type QueueListResult = {
  total: number;
  shown: number;
  items: QueueListItem[];
};

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > MAX_TARGET_CHARS
    ? `${flat.slice(0, MAX_TARGET_CHARS - 1)}…`
    : flat;
}

export async function queueList(
  args: Record<string, unknown>,
): Promise<QueueListResult> {
  const limit =
    typeof args.limit === "number" && Number.isFinite(args.limit)
      ? Math.min(MAX_LIMIT, Math.max(1, Math.floor(args.limit)))
      : DEFAULT_LIMIT;
  let store: Awaited<ReturnType<typeof openSessionStoreReadOnly>>;
  try {
    store = await openSessionStoreReadOnly();
  } catch {
    // No ledger yet: nothing has ever been queued.
    return { total: 0, shown: 0, items: [] };
  }
  try {
    const queued = listQueue(store);
    const items = queued.slice(0, limit).map((item) => ({
      id: item.actionId,
      op: item.action.op,
      target: oneLine(item.action.target),
      profile: item.action.profile,
      reasons: item.reasons,
      confidence: item.action.confidence,
      queuedAt: item.queuedAt,
    }));
    return { total: queued.length, shown: items.length, items };
  } finally {
    store.close();
  }
}
