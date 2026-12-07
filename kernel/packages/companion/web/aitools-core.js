// The AI tools pages, the pure part (T-349): what state a client is in. No DOM and no Tauri
// here, so it runs under Node for tests.
(() => {
  const LABELS = {
    connected: "Connected",
    off: "Off",
    repair: "Needs repair",
    unsupported: "Not supported",
  };

  // `row` is one client from GET /clients. A hook, plugin or chat watcher that is not fully in place is a
  // repair, even when the MCP entry itself is current.
  function clientState(row) {
    if (row.tier !== "supported") return "unsupported";
    if (!row.wired) return "off";
    const triggerBroken =
      (row.trigger === "hook" || row.trigger === "plugin") &&
      row.triggered !== "yes";
    const watcherBroken = Boolean(row.watcher) && row.watcher !== "current";
    return row.status !== "current" || triggerBroken || watcherBroken
      ? "repair"
      : "connected";
  }

  const api = { LABELS, clientState };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.OceanAiToolsCore = api;
})();
