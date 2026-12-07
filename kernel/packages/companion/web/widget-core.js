// The desktop widget, the pure part (T-350, plan phase 7): what it shows for each size. It
// reads the same hub state and lists as the eye and the popover, so the numbers match at any
// moment. No DOM and no Tauri here, so it runs under Node for tests.
(() => {
  const isNode = typeof module !== "undefined" && module.exports;
  const P = isNode ? require("./presence-core.js") : globalThis.OceanPresence;
  const A = isNode ? require("./approvals-core.js") : globalThis.OceanApprovals;

  // `items`: how many waiting items the size lists. The window's points live in Rust
  // (widget.rs `dimensions`); the page fills whatever window it gets.
  const SIZES = {
    small: { items: 0 },
    medium: { items: 1 },
    large: { items: 3 },
  };
  const sizeOf = (size) => (SIZES[size] ? size : "medium");

  // `hub` is the hub's state, `lists` its queue and running lists (Rust `hub_state`,
  // `hub_lists`). When the service cannot be reached nothing old is shown (plan 5.2).
  function widgetView(hub, lists, size) {
    const { state, count } = P.eyeState(hub, {});
    const { reachable, items, running } = A.fromHub(lists, hub);
    const cap = SIZES[sizeOf(size)].items;
    const run = running?.[0];
    return {
      state,
      label: P.LABELS[state],
      count,
      reachable,
      // null: unknown (not connected, or never read), never a guessed 0.
      running: running === null ? null : running.length,
      runningName: run ? run.label || run.taskId || run.profile || "" : "",
      items: items.slice(0, cap).map((item) => A.describe(item)),
      more: Math.max(0, items.length - cap),
    };
  }

  const api = { SIZES, sizeOf, widgetView };
  if (isNode) module.exports = api;
  else globalThis.OceanWidget = api;
})();
