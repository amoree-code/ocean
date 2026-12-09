// The actions a person takes on Ocean's items, in one place: the dashboard's buttons (core.js)
// and the Companion's approval card and eye popover all send them through run().
// No DOM: runs in Obsidian, in the app and under Node. Outside the Obsidian plugin it sets
// globalThis.OceanActions; inside it, obsidian.js sets module.exports last and wins.
const OceanActions = (() => {
  // op -> [path for an id, the dashboard's label]
  const OPS = {
    approve: [(id) => `/queue/${id}/approve`, "Approve"],
    reject: [(id) => `/queue/${id}/reject`, "Reject"],
    undo: [(id) => `/actions/${id}/undo`, "Undo"],
    accept: [(id) => `/rules/${id}/accept`, "Keep rule"],
    dismiss: [(id) => `/rules/${id}/dismiss`, "Drop rule"],
    cancel: [(id) => `/runs/${id}/cancel`, "Stop run"],
    retry: [(id) => `/runs/${id}/retry`, "Retry run"],
  };

  const label = (op) => OPS[op]?.[1] ?? op;

  // POSTs the action. request(path, method, body) -> { ok, status, json } (status 0 =
  // unreachable). Resolves to { ok, op, error }: error is the API's message, the HTTP status,
  // or null when there was no answer at all.
  async function run(request, op, id) {
    const entry = OPS[op];
    if (!entry) return { ok: false, op, error: `unknown action: ${op}` };
    const reply = await request(
      entry[0](encodeURIComponent(String(id ?? ""))),
      "POST",
      {},
    );
    return {
      ok: !!reply?.ok,
      op,
      error: reply?.ok ? null : reply?.json?.error || reply?.status || null,
    };
  }

  return { OPS, label, run };
})();
if (typeof module !== "undefined" && module.exports)
  module.exports = OceanActions;
else globalThis.OceanActions = OceanActions;
