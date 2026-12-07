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

  // First run (onboarding step 6): the clients the user can connect from there, in the
  // service's order. Connected and unsupported ones have nothing to do.
  const connectable = (rows) =>
    rows.filter((row) => {
      const state = clientState(row);
      return state === "off" || state === "repair";
    });

  // One connect attempt, from the service's reply `{ ok, status, json }`. A rate limit (429) is
  // its own answer: the rest can be tried again in a minute, they did not fail.
  function outcome(reply) {
    if (reply?.ok)
      return {
        ok: true,
        batch: reply.json?.batch ?? null,
        left: reply.json?.left ?? [],
      };
    if (reply?.status === 429) return { ok: false, retry: true };
    return {
      ok: false,
      error: reply?.json?.error || String(reply?.status ?? 0),
    };
  }

  // Connectors a profile uses and Ocean can prove are not signed in: a keychain secret that is not
  // filed. `signedIn: null` (an OAuth sign-in with the provider) cannot be checked here, so it is
  // never reported as a gap; only a plain `false` is.
  const connectorGaps = (connectors) =>
    connectors.filter(
      (c) => c.signedIn === false && (c.usedBy ?? []).length > 0,
    );

  const api = { LABELS, clientState, connectable, outcome, connectorGaps };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.OceanAiToolsCore = api;
})();
