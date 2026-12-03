// First-run flow, the pure part: the steps, the presets, resuming, and the closing summary.
// No DOM and no Tauri, so it runs under Node for tests. The screens are in onboarding-ui.js.
(() => {
  const S =
    typeof module !== "undefined" && module.exports
      ? require("./settings-core.js")
      : globalThis.OceanSettings;

  // Bump when a release adds something worth a "What's new" card; the flow then shows only the
  // new things (later), not everything again.
  const CURRENT_VERSION = 1;

  // `id` is the step number in the design (section 8.2) and is what `onboarding.step` stores.
  // Steps 4 to 6 (voice, shortcuts, AI tools) plug in as their slices land: `available: true`.
  const STEPS = [
    { id: 0, key: "welcome", title: "Welcome", available: true },
    { id: 1, key: "connection", title: "Ocean connection", available: true },
    { id: 2, key: "look", title: "Look", available: true },
    { id: 3, key: "eye", title: "The eye", available: true },
    { id: 4, key: "voice", title: "Voice", available: false },
    { id: 5, key: "shortcuts", title: "Shortcuts", available: false },
    { id: 6, key: "tools", title: "AI tools", available: false },
    { id: 7, key: "approvals", title: "Approvals and login", available: true },
    { id: 8, key: "done", title: "Done", available: true },
  ];
  const shown = () => STEPS.filter((s) => s.available);

  // Presets only fill toggles; every one stays visible and editable in the steps. `system` values
  // touch the operating system (a login item), so they are applied when the user reaches the step
  // that shows them, never at the moment the preset is picked.
  const PRESETS = [
    {
      id: "minimal",
      name: "Minimal",
      info: "Menu bar eye only. No voice, nothing connected, no start on login.",
      values: {
        "presence.mode": "menubar",
        "approvals.card": false,
        "approvals.banner": false,
        "voice.speak": false,
        "voice.listen": false,
      },
      system: { "general.startOnLogin": false },
    },
    {
      id: "balanced",
      name: "Balanced",
      info: "Floating eye with text bubbles, the approval card, theme follows macOS.",
      suggested: true,
      values: {
        "presence.mode": "bubbles",
        "approvals.card": true,
        "approvals.banner": false,
        "voice.speak": false,
        "voice.listen": false,
        "appearance.theme": "auto",
      },
      system: { "general.startOnLogin": false },
    },
    {
      id: "everything",
      name: "Everything",
      info: "Floating eye, voice in and out, notifications, start on login.",
      values: {
        "presence.mode": "bubbles",
        "approvals.card": true,
        "approvals.banner": true,
        "voice.speak": true,
        "voice.listen": true,
      },
      system: { "general.startOnLogin": true },
    },
  ];
  const presetById = (id) => PRESETS.find((p) => p.id === id) || null;

  // Settings the flow stores but nothing acts on yet. The screens say so.
  const PENDING = new Set([
    "presence.mode",
    "presence.size",
    "presence.corner",
    "presence.hideInFullscreen",
    "approvals.card",
    "approvals.banner",
    "approvals.quiet",
    "approvals.quietFrom",
    "approvals.quietTo",
    "approvals.confirm",
    "voice.speak",
    "voice.listen",
  ]);

  // A stored step (it may come from a newer build, or from a step that is not available yet)
  // resolves to the first available step at or after it, never past the last one.
  function resolveStep(stored) {
    const list = shown();
    const n = Number.isFinite(stored) ? stored : 0;
    return (list.find((s) => s.id >= n) || list[list.length - 1]).id;
  }
  function neighbour(step, direction) {
    const list = shown();
    const at = list.findIndex((s) => s.id === resolveStep(step));
    const to = Math.min(list.length - 1, Math.max(0, at + direction));
    return list[to].id;
  }
  const nextStep = (step) => neighbour(step, 1);
  const prevStep = (step) => neighbour(step, -1);
  const isLast = (step) => resolveStep(step) === shown()[shown().length - 1].id;
  const isFirst = (step) => resolveStep(step) === shown()[0].id;

  const needsOnboarding = (values) =>
    S.settingValue(values, "onboarding.version") < CURRENT_VERSION;

  // A new values map with `changes` laid over `values`; a change equal to the default removes
  // the key, so the file stays "only what differs".
  function withChanges(values, changes) {
    const next = { ...values };
    for (const [id, raw] of Object.entries(changes)) {
      const def = S.byId[id];
      const clean = def ? S.coerce(def, raw) : undefined;
      if (clean === undefined) continue;
      if (JSON.stringify(clean) === JSON.stringify(def.default))
        delete next[id];
      else next[id] = clean;
    }
    return next;
  }

  const applyPreset = (values, id) =>
    withChanges(values, {
      ...(presetById(id)?.values || {}),
      "onboarding.preset": presetById(id) ? id : "none",
    });
  const presetSystemValues = (id) => ({ ...(presetById(id)?.system || {}) });

  // Closing summary: what the flow covers, one line per setting, each pointing back to where it
  // lives. `where` is the Settings category, or null while the setting has no panel yet.
  const SUMMARY_IDS = [
    "general.language",
    "appearance.theme",
    "appearance.textSize",
    "presence.mode",
    "presence.size",
    "presence.corner",
    "presence.hideInFullscreen",
    "approvals.card",
    "approvals.banner",
    "approvals.quiet",
    "approvals.confirm",
    "voice.speak",
    "voice.listen",
    "general.startOnLogin",
  ];
  function valueText(def, v) {
    switch (def.type) {
      case "toggle":
        return v ? "On" : "Off";
      case "choice":
        return def.options.find((o) => o.value === v)?.label ?? String(v);
      case "number":
        return `${v}${def.unit || ""}`;
      default:
        return String(v);
    }
  }
  function summary(values) {
    const lines = [];
    for (const id of SUMMARY_IDS) {
      const def = S.byId[id];
      // Quiet hours reads better as one line with its times.
      if (id === "approvals.quiet" && S.settingValue(values, id)) {
        lines.push({
          id,
          label: def.label,
          value: `${S.settingValue(values, "approvals.quietFrom")} - ${S.settingValue(values, "approvals.quietTo")}`,
          where: null,
          pending: true,
        });
        continue;
      }
      // Sub-settings of a feature that is off add nothing.
      if (
        [
          "presence.size",
          "presence.corner",
          "presence.hideInFullscreen",
        ].includes(id) &&
        ["off", "menubar"].includes(S.settingValue(values, "presence.mode"))
      )
        continue;
      lines.push({
        id,
        label: def.label,
        value: valueText(def, S.settingValue(values, id)),
        where: def.hidden ? null : def.category,
        pending: PENDING.has(id),
      });
    }
    return lines;
  }

  const api = {
    CURRENT_VERSION,
    STEPS,
    PRESETS,
    PENDING,
    shown,
    presetById,
    resolveStep,
    nextStep,
    prevStep,
    isFirst,
    isLast,
    needsOnboarding,
    withChanges,
    applyPreset,
    presetSystemValues,
    summary,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.OceanOnboarding = api;
})();
