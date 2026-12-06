// Keeps the app's shared settings equal to the service's copy, which the Obsidian plugin also
// reads (T-348 S6). Pure of the page: the caller gives it the service call, the current values
// and how to apply one. The merge rule is OceanSharedSettings.plan (packages/ui).
//
//   const sync = OceanSettingsSync.create({ shared, request, values, apply, log });
//   sync.pull()           read the service's copy and apply what differs (start, focus, timer)
//   sync.pushChanges()    send what the owner changed since the last agreement
const OceanSettingsSync = (() => {
  const POLL_MS = 10000;

  function create({ shared, request, values, apply, log = () => {} }) {
    let known = null; // the non-default values the service last agreed to
    let rev = null;
    let first = true;
    let busy = false;

    const local = () => shared.nonDefault((id) => values()[id]);
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

    async function call(path, method, body) {
      try {
        return await request(path, method, body);
      } catch {
        return { ok: false, status: 0, json: null };
      }
    }

    // What differs between this face and the agreement, as service changes.
    function changes() {
      const now = local();
      return shared.IDS.filter((id) => !same(now[id], known[id])).map((id) => ({
        id,
        value: id in now ? now[id] : null,
      }));
    }

    async function send() {
      if (!known) return;
      const list = changes();
      if (!list.length) return;
      const reply = await call("/settings", "POST", { changes: list });
      if (reply.ok && typeof reply.json?.rev === "number") {
        known = local();
        rev = reply.json.rev;
      } else log(`settings sync: push failed (${reply.status})`);
    }

    async function pull() {
      if (busy) return;
      busy = true;
      try {
        const remote = shared.remoteOf(await call("/settings", "GET"));
        if (!remote || (!first && remote.rev === rev)) return;
        const plan = shared.plan({
          local: local(),
          remote: remote.values,
          first,
        });
        first = false;
        rev = remote.rev;
        known = remote.values;
        for (const [id, value] of Object.entries(plan.pull))
          await apply(id, value);
        if (Object.keys(plan.push).length) await send();
      } finally {
        busy = false;
      }
    }

    async function pushChanges() {
      // Wait for a pull in flight: it moves `known`, and a push before it would be undone.
      while (busy) await new Promise((r) => setTimeout(r, 50));
      busy = true;
      try {
        await send();
      } finally {
        busy = false;
      }
    }

    return { pull, pushChanges, POLL_MS };
  }

  return { create, POLL_MS };
})();
if (typeof module !== "undefined" && module.exports)
  module.exports = OceanSettingsSync;
else globalThis.OceanSettingsSync = OceanSettingsSync;
