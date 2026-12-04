// Presence core (T-347 S7, plan section 5): which state the eye shows, whether it hides, and
// which events become a speech bubble and when. No DOM and no Tauri, so it runs under Node.
(() => {
  const Approvals =
    typeof module !== "undefined" && module.exports
      ? require("./approvals-core.js")
      : globalThis.OceanApprovals;

  // How long a failed run keeps the eye in its error look.
  const ERROR_MS = 60_000;

  // The eye's state, first match wins. Honesty rule (plan 5.2): when the service cannot be
  // reached the eye says so; it never shows a calm idle eye on stale data.
  //   hub: { connection, needs_you, paused, running } as the Rust hub sends it
  //   local: { listening, speaking, thinking, failedAt, now }
  function eyeState(hub, local = {}) {
    const connection = hub?.connection;
    if (connection === "offline" || connection === "no_token")
      return { state: "offline", count: 0 };
    if (connection !== "live") return { state: "connecting", count: 0 };
    const count = hub.needs_you ?? 0;
    if (hub.paused) return { state: "paused", count };
    const now = local.now ?? Date.now();
    if (local.failedAt && now - local.failedAt < ERROR_MS)
      return { state: "error", count };
    if (local.listening) return { state: "listening", count };
    if (local.speaking) return { state: "speaking", count };
    if (local.thinking) return { state: "thinking", count };
    if (count > 0) return { state: "needs-you", count };
    if ((hub.running ?? 0) > 0) return { state: "working", count };
    return { state: "idle", count };
  }

  // What the eye's tooltip and screen readers say for each state.
  const LABELS = {
    offline: "Not connected",
    connecting: "Connecting",
    paused: "Ocean is paused",
    error: "A run failed",
    listening: "Listening",
    speaking: "Speaking",
    thinking: "Thinking",
    "needs-you": "Needs you",
    working: "Working",
    idle: "Idle",
  };

  // "Hide while idle": hidden only when nothing at all is going on. Anything else shows it.
  const hideWhileIdle = (get, state) =>
    !!get("presence.hideWhenIdle") && state === "idle";

  // An event the eye may speak about. `prev` and `next` are hub states, `run` an `ocean-event`
  // run payload. Returns { kind, text, args, actions } or null.
  function bubbleForHub(prev, next) {
    const before = prev?.needs_you ?? 0;
    const after = next?.needs_you ?? 0;
    if (next?.connection === "live" && after > before)
      return {
        kind: "needsYou",
        text: after === 1 ? "1 item needs you" : "{0} items need you",
        args: [after],
        actions: ["review"],
      };
    if (prev?.connection === "live" && next?.connection === "offline")
      return {
        kind: "errors",
        text: "Ocean went away",
        args: [],
        actions: ["open"],
      };
    return null;
  }

  const runName = (run) =>
    run?.label || run?.taskId || run?.profile || run?.runId || "";

  function bubbleForRun(run) {
    if (run?.state === "done")
      return {
        kind: "runs",
        text: "Run finished: {0}",
        args: [runName(run)],
        actions: ["open"],
      };
    if (run?.state === "failed")
      return {
        kind: "errors",
        text: "Run failed: {0}",
        args: [runName(run)],
        actions: ["open"],
      };
    return null;
  }

  const KIND_SETTING = {
    needsYou: "presence.bubbleNeedsYou",
    runs: "presence.bubbleRuns",
    errors: "presence.bubbleErrors",
  };

  // Whether a bubble may show now: the mode has bubbles, its kind is on, it is not quiet time
  // (the approvals quiet hours), and the last bubble was long enough ago. Errors skip the gap.
  function allowBubble(get, bubble, lastAt, date) {
    if (!bubble) return false;
    if (get("presence.mode") !== "bubbles") return false;
    if (!get(KIND_SETTING[bubble.kind])) return false;
    if (
      get("approvals.quiet") &&
      Approvals.inQuiet(
        date,
        get("approvals.quietFrom"),
        get("approvals.quietTo"),
      )
    )
      return false;
    if (bubble.kind === "errors") return true;
    const gap = Math.max(0, Number(get("presence.bubbleGap")) || 0) * 1000;
    return !lastAt || date.getTime() - lastAt >= gap;
  }

  // The eye's size in pixels inside its window (the window is a little larger for the badge).
  const EYE_PX = { small: 36, medium: 48, large: 68 };
  const eyePx = (size) => EYE_PX[size] ?? EYE_PX.medium;

  // Today's spend from `GET /cost?days=1&by=day` (one group per day, keyed YYYY-MM-DD).
  // No group for today is zero; an answer without groups is unknown.
  function costToday(json, todayKey) {
    if (!Array.isArray(json?.groups)) return null;
    const today = json.groups.find((g) => g?.key === todayKey);
    return typeof today?.cost === "number" ? today.cost : 0;
  }

  const api = {
    eyeState,
    LABELS,
    hideWhileIdle,
    bubbleForHub,
    bubbleForRun,
    allowBubble,
    eyePx,
    costToday,
    ERROR_MS,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.OceanPresence = api;
})();
