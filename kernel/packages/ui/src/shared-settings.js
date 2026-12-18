// The settings the Companion app and the Obsidian plugin keep in common (T-348 S6), and the rule
// for merging the two copies. The service keeps one stored copy (`GET/POST /settings`); each face
// reads it, applies what differs and writes what the owner changes. No DOM, no host API: runs in
// Obsidian, in the app and under Node. Outside the Obsidian plugin it sets
// globalThis.OceanSharedSettings; inside it, obsidian.js sets module.exports last and wins.
// The service lists the same ids and values (cli/src/infrastructure/settings/shared-settings.ts);
// a test keeps the two equal.
const OceanSharedSettings = (() => {
  const DEFAULTS = {
    "appearance.theme": "auto",
    "appearance.letterCase": "sentence",
    "appearance.reduceMotion": false,
    "ai.enabled": true,
    "network.offline": false,
  };
  const IDS = Object.keys(DEFAULTS);
  const CHOICES = {
    "appearance.theme": ["auto", "dark", "paper", "contrast"],
    "appearance.letterCase": ["upper", "sentence"],
  };

  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // Whether `value` is one this id accepts.
  function valid(id, value) {
    if (!(id in DEFAULTS)) return false;
    if (CHOICES[id]) return CHOICES[id].includes(value);
    return typeof value === typeof DEFAULTS[id];
  }

  // The shared values that differ from the default, read through `get(id)`. A face stores only
  // those, as the service does: a missing id means the default.
  function nonDefault(get) {
    const out = {};
    for (const id of IDS) {
      const value = get(id);
      if (valid(id, value) && !same(value, DEFAULTS[id])) out[id] = value;
    }
    return out;
  }

  // What to do after reading the stored copy. `local` and `remote` hold non-default values.
  // pull: id -> the value to apply here (null: back to the default). push: id -> the value to
  // send to the service. Only the first read pushes: a value this face already has and the store
  // lacks is kept and shared. After that a missing id in the store means the default, so a reset
  // made on the other face arrives here as a reset.
  function plan({ local, remote, first }) {
    const pull = {};
    const push = {};
    for (const id of IDS) {
      const l = local[id];
      const r = remote[id];
      if (same(l, r)) continue;
      if (first && r === undefined && l !== undefined) push[id] = l;
      else pull[id] = r === undefined ? null : r;
    }
    return { pull, push };
  }

  // The plugin keeps theme and letter case where the shared core reads them (data.theme,
  // data.letterCase) and the rest under data.shared.
  function fromData(data) {
    return nonDefault((id) =>
      id === "appearance.theme"
        ? data.theme
        : id === "appearance.letterCase"
          ? data.letterCase
          : data.shared?.[id],
    );
  }

  // Writes one shared value into the plugin's data (null: the default).
  function intoData(data, id, value) {
    if (!(id in DEFAULTS)) return;
    const next = value === null ? DEFAULTS[id] : value;
    if (id === "appearance.theme") data.theme = next;
    else if (id === "appearance.letterCase") data.letterCase = next;
    else {
      data.shared = { ...data.shared };
      if (value === null) delete data.shared[id];
      else data.shared[id] = next;
    }
  }

  // The service's reply as plain values, or null when it is not a settings reply.
  function remoteOf(reply) {
    const json = reply?.ok ? reply.json : null;
    if (!json || typeof json.rev !== "number" || !json.values) return null;
    const values = {};
    for (const id of IDS)
      if (valid(id, json.values[id])) values[id] = json.values[id];
    return { rev: json.rev, values };
  }

  return {
    IDS,
    DEFAULTS,
    CHOICES,
    valid,
    nonDefault,
    plan,
    fromData,
    intoData,
    remoteOf,
  };
})();
if (typeof module !== "undefined" && module.exports)
  module.exports = OceanSharedSettings;
else globalThis.OceanSharedSettings = OceanSharedSettings;
