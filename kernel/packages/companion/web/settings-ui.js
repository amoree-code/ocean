// The Settings panel and the theme layers. Rendered from the registry in settings-core.js;
// stores go through the Rust hub (`settings_set`). Every change applies live, there is no Save.
const S = globalThis.OceanSettings;
const K = globalThis.OceanShortcuts;
const I18N = globalThis.OceanI18n;

const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  for (const kid of kids.flat()) {
    if (kid == null) continue;
    node.append(kid);
  }
  return node;
};

globalThis.OceanSettingsUI = function createSettingsUI({
  invoke,
  listen,
  core,
  mount,
  log,
}) {
  const host = mount.host;
  const T = (text, ...args) => I18N.T(text, ...args);
  const listeners = []; // called after the UI language changes
  let actionHandler = null; // set by the onboarding: "Run setup again" and friends
  let values = {};
  let notice = null;
  let category = "general";
  let query = "";
  let changedOnly = false;
  let open = false;
  let base = {}; // resolved colours of the active built-in theme, {tokenId: "#rrggbb"}
  let shipped = {}; // shipped font stacks, {role: "css value"}
  let appliedVars = [];
  let snippetNames = [];
  let panel;
  let pane;
  let status;
  let bar;
  let search;
  let heading;
  const snippetCss = new Map(); // name -> text, cached per rescan
  let recording = null; // {id, stop} while the shortcut recorder listens
  let shortcutState = { active: {}, failed: {}, paused: false }; // from Rust
  const keyNotes = {}; // setting id -> one-shot note shown under its keys
  const aiTools = globalThis.OceanAiTools({
    invoke,
    T,
    el,
    refresh: (id) => {
      if (open) refreshRow(id);
    },
    confirms: () => S.settingValue(values, "tools.confirm") !== false,
  });

  // ---------- layers ----------
  const hex6 = (c) => {
    const s = String(c || "").trim();
    if (/^#[0-9a-f]{3}$/i.test(s))
      return `#${[...s.slice(1)].map((x) => x + x).join("")}`.toLowerCase();
    return /^#[0-9a-f]{6}$/i.test(s) ? s.toLowerCase() : null;
  };

  async function applySnippets() {
    for (const node of [
      ...mount.shadow.querySelectorAll("style[data-snippet]"),
    ])
      node.remove();
    const enabled = S.settingValue(values, "appearance.snippets");
    for (const name of enabled) {
      if (!snippetNames.includes(name)) continue;
      try {
        if (!snippetCss.has(name))
          snippetCss.set(name, await invoke("snippet_read", { name }));
        const style = el("style", { textContent: snippetCss.get(name) });
        style.dataset.snippet = name;
        mount.shadow.append(style);
      } catch (error) {
        log(`snippet ${name}: ${error}`);
      }
    }
  }

  function applyLayers() {
    // Theme: the shared core owns data.theme; keep it in step with the setting.
    const theme = S.settingValue(values, "appearance.theme");
    const letterCase = S.settingValue(values, "appearance.letterCase");
    if ((core.data.letterCase || "sentence") !== letterCase) {
      core.data.letterCase = letterCase;
      for (const m of core.mounts) m.last = "";
      core.refreshAll();
      core.save();
    }
    if (core.data.theme !== theme) {
      core.data.theme = theme;
      core.applyThemeAll();
      for (const m of core.mounts) m.last = ""; // force a repaint so the THEME chip follows
      core.refreshAll();
      core.save();
    }
    relayer();
    // The THEME chip moves the core before the host's data-theme is set, so this read can
    // still see the old theme. Read again next frame; repaint the panel only if it changed.
    requestAnimationFrame(() => {
      const before = JSON.stringify(base);
      relayer();
      if (open && JSON.stringify(base) !== before) render();
    });
    applyMotion();
    applySnippets();
    for (const m of core.mounts) m.last = "";
  }

  // Remove our overrides, read the base theme, then lay the overrides back.
  function relayer() {
    for (const name of appliedVars) host.style.removeProperty(name);
    const cs = getComputedStyle(host);
    base = {};
    for (const t of S.TOKENS)
      base[t.id] = hex6(cs.getPropertyValue(t.css)) || "#000000";
    shipped = {};
    for (const r of S.FONT_ROLES)
      shipped[r.id] = cs.getPropertyValue(r.css).trim();
    const vars = S.layerVars(values, shipped);
    appliedVars = Object.keys(vars);
    for (const [name, value] of Object.entries(vars))
      host.style.setProperty(name, value);
    paintPanelColours(vars);
  }

  // The motion variables only reach the animations that read them; the blink, speak and nudge
  // loops have fixed durations. Reduce motion is an accessibility switch, so it must stop all of
  // them: one rule in the shadow root, removed when the setting is off.
  function applyMotion() {
    mount.shadow.querySelector("style[data-motion]")?.remove();
    const reduce = S.settingValue(values, "appearance.reduceMotion");
    document.documentElement.toggleAttribute("data-reduce-motion", reduce); // the panel
    if (!reduce) return;
    const style = el("style", {
      textContent:
        "*,*::before,*::after{animation:none !important;transition:none !important}",
    });
    style.dataset.motion = "1";
    mount.shadow.append(style);
  }

  // The panels sit outside the dashboard's shadow root and read the shared tokens from the page
  // root (tokens.css): give the root the dashboard's theme, and the same overrides as the host.
  let rootVars = [];
  function paintPanelColours(vars) {
    const root = document.documentElement;
    root.dataset.theme = host.getAttribute("data-theme") || "dark";
    if (!vars) return;
    for (const name of rootVars) root.style.removeProperty(name);
    rootVars = Object.keys(vars);
    for (const [name, value] of Object.entries(vars))
      root.style.setProperty(name, value);
  }

  // ---------- storing ----------
  const hooks = {}; // onUserChange(id): set by the page that shares settings with Obsidian
  // `remote` marks a value that came from the shared copy: it is not sent back.
  async function setValue(id, raw, { remote = false } = {}) {
    const def = S.byId[id];
    const clean = S.coerce(def, raw);
    if (clean === undefined) return;
    if (JSON.stringify(clean) === JSON.stringify(S.settingValue(values, id)))
      return;
    const isDefault = JSON.stringify(clean) === JSON.stringify(def.default);
    const before = values;
    values = { ...values };
    if (isDefault) delete values[id];
    else values[id] = clean;
    applyLayers();
    if (id === "ai.enabled") refreshAi();
    let saved = true;
    try {
      await invoke("settings_set", { id, value: isDefault ? null : clean });
    } catch (error) {
      // Nothing was stored: put the old value back so the panel tells the truth.
      saved = false;
      values = before;
      applyLayers();
      say(T("Could not save: {0}", error));
      if (id.startsWith("shortcuts."))
        keyNotes[id] = T("Taken by another app or by macOS. Pick other keys.");
    }
    if (id === "general.language") syncLanguage();
    else refreshRow(id);
    if (saved && !remote) hooks.onUserChange?.(id);
    return saved;
  }
  const reset = (id) => setValue(id, S.byId[id].default);

  // Setup progress is this machine's own state: a reset, an import or a section reset keeps it.
  async function replaceAll(next) {
    values = { ...next, ...S.localOnly(values) };
    try {
      await invoke("settings_replace", { values });
    } catch (error) {
      say(T("Could not save: {0}", error));
    }
    applyLayers();
    if (!syncLanguage()) render();
  }

  // Several settings in one write (a preset, or a setup reset). Invalid ids and values are
  // dropped; a value equal to its default removes the key.
  async function setMany(changes) {
    const next = { ...values };
    for (const [id, raw] of Object.entries(changes)) {
      const def = S.byId[id];
      const clean = def ? S.coerce(def, raw) : undefined;
      if (clean === undefined) continue;
      if (JSON.stringify(clean) === JSON.stringify(def.default))
        delete next[id];
      else next[id] = clean;
    }
    values = next;
    try {
      await invoke("settings_replace", { values });
    } catch (error) {
      say(T("Could not save: {0}", error));
    }
    applyLayers();
    if (!syncLanguage() && open) render();
  }

  // The language is a setting like any other; what it changes is the text and the direction of
  // the panel and the setup flow (never the dashboard, whose layout the shared UI owns).
  // Returns true when it rebuilt the panel.
  let builtFor = null;
  function syncLanguage() {
    const wanted = S.settingValue(values, "general.language");
    if (builtFor === wanted && panel) return false;
    I18N.setLang(wanted);
    builtFor = I18N.lang;
    document.documentElement.lang = I18N.lang;
    const wasOpen = open;
    panel?.remove();
    build();
    titleGear();
    if (wasOpen) {
      panel.hidden = false;
      render();
    }
    for (const fn of listeners) fn();
    return true;
  }

  function say(text) {
    if (status) status.textContent = text;
  }

  // ---------- rows ----------
  const dot = (id) =>
    el("span", {
      className: `dot${S.isChanged(values, id) ? " on" : ""}`,
      title: T("Differs from the default"),
    });

  function control(def) {
    const v = S.settingValue(values, def.id);
    switch (def.type) {
      case "toggle": {
        const box = el("input", {
          type: "checkbox",
          className: "switch",
          checked: v,
        });
        box.setAttribute("role", "switch");
        box.setAttribute("aria-label", T(def.label));
        box.onchange = () => setValue(def.id, box.checked);
        return box;
      }
      case "choice": {
        if (def.adopted) {
          const picker = listenerPicker(def, v);
          if (picker) return picker;
        }
        // A few short options read better as a segmented control than as a menu.
        const labels = def.options.map((o) => T(o.label));
        if (labels.length <= 4 && labels.join("").length <= 40) {
          const seg = el(
            "div",
            { className: "seg" },
            def.options.map((o, i) => {
              const b = el("button", {
                type: "button",
                textContent: labels[i],
                className: o.value === v ? "on" : "",
              });
              b.setAttribute("role", "radio");
              b.setAttribute("aria-checked", String(o.value === v));
              b.onclick = () => o.value !== v && setValue(def.id, o.value);
              return b;
            }),
          );
          seg.setAttribute("role", "radiogroup");
          seg.setAttribute("aria-label", T(def.label));
          return seg;
        }
        const select = el(
          "select",
          {},
          def.options.map((o) =>
            el("option", {
              value: o.value,
              textContent: T(o.label),
              selected: o.value === v,
            }),
          ),
        );
        select.setAttribute("aria-label", T(def.label));
        select.onchange = () => setValue(def.id, select.value);
        return select;
      }
      case "number": {
        const out = el("span", {
          className: "num",
          textContent: `${v}${def.unit || ""}`,
        });
        const range = el("input", {
          type: "range",
          min: def.min,
          max: def.max,
          step: def.step,
          value: v,
        });
        range.setAttribute("aria-label", T(def.label));
        let timer;
        range.oninput = () => {
          out.textContent = `${range.value}${def.unit || ""}`;
          clearTimeout(timer);
          timer = setTimeout(() => setValue(def.id, Number(range.value)), 120);
        };
        return el("span", { className: "range" }, range, out);
      }
      case "text": {
        if (def.id.startsWith("appearance.font.")) return fontPicker(def, v);
        const input = el("input", {
          type: "text",
          value: v,
          placeholder: T(def.placeholder || ""),
          maxLength: def.max || 200,
        });
        input.setAttribute("aria-label", T(def.label));
        input.onchange = () => setValue(def.id, input.value);
        return input;
      }
      case "time": {
        const input = el("input", { type: "time", value: v });
        input.setAttribute("aria-label", T(def.label));
        input.onchange = () => setValue(def.id, input.value);
        return input;
      }
      case "action": {
        const button = el("button", { textContent: T(def.button) });
        button.onclick = () =>
          def.action === "speakTest"
            ? speakTest()
            : actionHandler?.(def.action);
        return button;
      }
      case "systemvoice":
        return voicePicker(def, v);
      case "tokens":
        return tokensEditor(def, v);
      case "snippets":
        return snippetsEditor(def, v);
      case "voicepacks":
        return voicePacks();
      case "aiclients":
        return aiTools.clients();
      case "aiconnectors":
        return aiTools.connectors();
      case "aiskills":
        return aiTools.skills();
      case "memory":
        return aiTools.memory();
      case "aiprovider":
        return aiProviders();
      case "shortcut":
        return shortcutControl(def, v);
      default:
        return null;
    }
  }

  // ---------- shortcuts ----------
  // Tooltip of the dashboard's Settings entry: the name and its live keys.
  function gearTitle() {
    const keys = K.label(S.bindingOf(values, "openSettings"));
    return keys ? `${T("Settings")} (${keys})` : T("Settings");
  }
  function titleGear() {
    for (const m of core.mounts) m.last = "";
    core.refreshAll();
  }

  function shortcutControl(def, binding) {
    const command = def.id.slice("shortcuts.".length);
    const keycap = el("button", {
      className: "keycap",
      textContent: binding ? K.label(binding) : T("Off"),
    });
    keycap.setAttribute("aria-label", T("{0}: change keys", T(def.label)));
    const off = el("button", {
      className: "link",
      textContent: T("turn off"),
      hidden: !binding,
    });
    off.onclick = () => setValue(def.id, "");
    const note = el("div", { className: "keynote" });
    note.setAttribute("role", "status");
    if (keyNotes[def.id]) {
      note.textContent = keyNotes[def.id];
      note.classList.add("bad");
      delete keyNotes[def.id];
    } else if (shortcutState.failed?.[def.id]) {
      note.textContent = T(
        "The system refused these keys: another app may use them.",
      );
      note.classList.add("bad");
    }
    keycap.onclick = () => record(def, command, keycap, note);
    return el(
      "div",
      { className: "shortcut" },
      el("div", { className: "keys" }, keycap, off),
      note,
    );
  }

  function record(def, command, keycap, note) {
    recording?.stop();
    const global = K.byId[command].scope === "global";
    if (global) invoke("shortcuts_recording", { on: true });
    keycap.textContent = T("Press keys…");
    keycap.classList.add("rec");
    note.className = "keynote";
    note.textContent = T("Esc cancels, ⌫ turns it off.");
    const stop = () => {
      document.removeEventListener("keydown", onKey, true);
      keycap.removeEventListener("blur", onBlur);
      recording = null;
      if (global) invoke("shortcuts_recording", { on: false });
    };
    const onBlur = () => {
      stop();
      refreshRow(def.id);
    };
    const onKey = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        stop();
        refreshRow(def.id);
        return;
      }
      if (e.key === "Backspace" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        stop();
        setValue(def.id, "");
        return;
      }
      const b = K.fromEvent(e);
      if (!b) return; // a modifier alone: keep listening
      const issue = K.problem(b);
      if (issue) {
        note.textContent = T(issue);
        return;
      }
      stop();
      applyBinding(def, command, b, keycap, note);
    };
    document.addEventListener("keydown", onKey, true);
    keycap.addEventListener("blur", onBlur);
    recording = { id: def.id, stop };
  }

  async function applyBinding(def, command, b, keycap, note) {
    const bindingFor = (c) => S.bindingOf(values, c);
    const [other] = K.conflicts(command, b, bindingFor);
    if (!other) return saveBinding(def.id, b);
    keycap.classList.remove("rec");
    keycap.textContent = K.label(b);
    const otherId = `shortcuts.${other}`;
    const swap = el("button", { className: "primary", textContent: T("Swap") });
    swap.onclick = async () => {
      const mine = bindingFor(command);
      const theirs = bindingFor(other);
      if (!(await setValue(otherId, mine))) return;
      if (!(await saveBinding(def.id, b))) await setValue(otherId, theirs);
      else refreshRow(otherId);
    };
    const both = el("button", { textContent: T("Keep both") });
    both.hidden = !K.canKeepBoth(command, other);
    both.onclick = () => saveBinding(def.id, b);
    const cancel = el("button", { textContent: T("Cancel") });
    cancel.onclick = () => refreshRow(def.id);
    note.className = "keynote conflict";
    note.replaceChildren(
      el("span", {
        textContent: T(
          "{0} is already used by “{1}”.",
          K.label(b),
          T(K.byId[other].label),
        ),
      }),
      el("span", { className: "btns" }, swap, both, cancel),
    );
  }

  // Stores a binding; a known macOS shortcut is allowed but named.
  async function saveBinding(id, b) {
    const ok = await setValue(id, b);
    const sys = K.systemName(b);
    if (ok && sys) {
      keyNotes[id] = T("Also a macOS shortcut: {0}. Ocean takes it.", T(sys));
      refreshRow(id);
    }
    if (id === "shortcuts.openSettings") titleGear();
    return ok;
  }

  // In-window commands. Global ones come from Rust and never reach here as key events.
  const RUN = {
    openSettings: () => toggle(),
    // Through the setting, so the panel and the store follow (applyLayers moves the core).
    cycleTheme: () => {
      const order = ["auto", "dark", "paper", "contrast"];
      const now = S.settingValue(values, "appearance.theme");
      setValue("appearance.theme", order[(order.indexOf(now) + 1) % 4]);
    },
    customize: () => {
      toggle(false);
      core.customize();
    },
  };
  function onWindowKey(e) {
    if (recording) return;
    if (e.key === "Escape" && open) {
      toggle(false);
      return;
    }
    const b = K.fromEvent(e);
    if (!b || K.problem(b)) return;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(
      e.composedPath()[0]?.tagName || "",
    );
    if (typing && !/Command|Control/.test(b)) return;
    let ran = false;
    for (const c of K.COMMANDS) {
      if (!c.ships || c.scope !== "window" || !RUN[c.id]) continue;
      if (S.bindingOf(values, c.id) !== b) continue;
      RUN[c.id]();
      ran = true;
    }
    if (ran) e.preventDefault();
  }

  function tokensEditor(def, tokens) {
    const eff = (id) => tokens[id] || base[id];
    const grid = el("div", { className: "tokens" });
    for (const t of S.TOKENS) {
      const color = el("input", {
        type: "color",
        value: hex6(eff(t.id)) || "#000000",
      });
      color.setAttribute("aria-label", T(t.label));
      const text = el("input", {
        type: "text",
        value: eff(t.id),
        maxLength: 7,
      });
      text.setAttribute("aria-label", T("{0} hex", T(t.label)));
      const commit = (hex) => {
        const h = hex6(hex);
        if (!h) {
          text.value = eff(t.id);
          return;
        }
        setValue(def.id, { ...S.settingValue(values, def.id), [t.id]: h });
      };
      color.onchange = () => commit(color.value);
      text.onchange = () => commit(text.value);
      const undo = el("button", {
        className: "link",
        textContent: T("reset"),
        hidden: !tokens[t.id],
      });
      undo.onclick = () => {
        const next = { ...S.settingValue(values, def.id) };
        delete next[t.id];
        setValue(def.id, next);
      };
      grid.append(
        el(
          "label",
          { className: "tok" },
          el("span", { textContent: T(t.label) }),
          color,
          text,
          undo,
        ),
      );
    }
    const meter = el("div", { className: "meter" });
    for (const [fg, bg] of S.PAIRS) {
      const r = S.contrast(eff(fg), eff(bg));
      const label = (id) => T(S.TOKENS.find((t) => t.id === id).label);
      const bad = r !== null && r < 4.5;
      meter.append(
        el(
          "div",
          { className: bad ? "pair bad" : "pair" },
          el("span", { textContent: T("{0} on {1}", label(fg), label(bg)) }),
          el("b", { textContent: r === null ? "?" : `${r.toFixed(2)}:1` }),
          el("em", { textContent: bad ? T("fails AA") : T("AA ok") }),
        ),
      );
    }
    return el("div", { className: "stack" }, grid, meter);
  }

  function snippetsEditor(def, enabled) {
    const list = el("div", { className: "stack" });
    if (!snippetNames.length)
      list.append(
        el("p", {
          className: "hint",
          textContent: T("No .css files in the snippets folder yet."),
        }),
      );
    for (const name of snippetNames) {
      const box = el("input", {
        type: "checkbox",
        checked: enabled.includes(name),
      });
      box.setAttribute("role", "switch");
      box.onchange = () => {
        const now = new Set(S.settingValue(values, def.id));
        if (box.checked) now.add(name);
        else now.delete(name);
        setValue(def.id, [...now]);
      };
      list.append(
        el(
          "label",
          { className: "snip" },
          box,
          el("span", { textContent: name }),
        ),
      );
    }
    const open = el("button", { textContent: T("Open snippets folder") });
    open.onclick = async () => {
      try {
        say(T("Snippets folder: {0}", await invoke("snippets_open")));
      } catch (error) {
        say(`${error}`);
      }
    };
    const rescan = el("button", { textContent: T("Rescan") });
    rescan.onclick = async () => {
      await loadSnippets();
      snippetCss.clear();
      applyLayers();
      refreshRow(def.id);
    };
    return el(
      "div",
      { className: "stack" },
      list,
      el("div", { className: "btns" }, open, rescan),
    );
  }

  // ---------- voice packs (S7v) ----------
  // From Rust: {id, label, bytes, licence, source, downloadable, installed, progress, partial}
  let packs = [];
  let packNote = ""; // last download result
  let voiceHooked = false;
  let testing = false; // the test microphone is open
  let heard = null; // last test result: {text, language, pack, ms} or {error}

  const size = (bytes) =>
    bytes >= 1e9
      ? `${(bytes / 1e9).toFixed(1)} GB`
      : `${Math.round(bytes / 1e6)} MB`;

  async function loadPacks() {
    try {
      packs = await invoke("voice_packs");
    } catch (error) {
      packs = [];
      packNote = `${error}`;
    }
  }

  // ---------- speaking ----------
  let systemVoices = null; // [{ name, locale }] from `say -v ?`, loaded once
  async function loadVoices() {
    try {
      systemVoices = await invoke("speech_voices");
    } catch {
      systemVoices = [];
    }
  }

  // Voices the owner adopted and approved, from the service; asked again each time the page
  // opens, so a new or removed one shows.
  let adoptedVoices = null;
  async function loadAdoptedVoices() {
    const reply = await aiCall("/voices", "GET");
    adoptedVoices = (reply.ok && reply.json?.voices) || [];
  }

  // A pack setting with the adopted speech-to-text servers for its language beside the packs.
  // With none adopted it stays the plain choice (null).
  function listenerPicker(def, v) {
    if (!adoptedVoices) {
      loadAdoptedVoices().then(() => {
        if (open && adoptedVoices.length) refreshRow(def.id);
      });
    }
    const servers = (adoptedVoices || []).filter(
      (s) => s.slot === "stt" && s.languages.includes(def.lang),
    );
    if (!servers.length && !String(v).startsWith("adopted:")) return null;
    const choices = [
      ...def.options.map((o) => [o.value, T(o.label)]),
      ...servers.map((s) => [`adopted:${s.name}`, s.repo || s.name]),
    ];
    // The chosen server stays listed even when it is gone, so the setting reads true.
    if (!choices.some(([value]) => value === v)) choices.unshift([v, v]);
    const select = el(
      "select",
      {},
      choices.map(([value, label]) =>
        el("option", { value, textContent: label, selected: value === v }),
      ),
    );
    select.setAttribute("aria-label", T(def.label));
    select.onchange = () => setValue(def.id, select.value).then(refreshPacks);
    return select;
  }

  function voicePicker(def, v) {
    if (!adoptedVoices) {
      loadAdoptedVoices().then(() => open && refreshRow(def.id));
    }
    if (!systemVoices) {
      loadVoices().then(() => open && refreshRow(def.id));
    }
    const names = (systemVoices || [])
      .filter((x) => x.locale.startsWith(`${def.lang}_`))
      .map((x) => x.name);
    const choices = names.map((name) => [name, name]);
    for (const voice of adoptedVoices || [])
      if (voice.slot !== "stt" && voice.languages.includes(def.lang))
        choices.push([`adopted:${voice.name}`, voice.repo || voice.name]);
    // The chosen voice stays listed even when it is gone, so the setting reads true.
    if (!choices.some(([value]) => value === v)) choices.unshift([v, v]);
    const select = el(
      "select",
      {},
      choices.map(([value, label]) =>
        el("option", { value, textContent: label, selected: value === v }),
      ),
    );
    select.setAttribute("aria-label", T(def.label));
    select.onchange = () => setValue(def.id, select.value);
    return select;
  }

  function speakTest() {
    invoke("speak_now", {
      text: T("Hello, I am Ocean. This is how I sound. Two items need you."),
      lang: I18N.lang,
    }).catch((error) => log(`speak test: ${error}`));
  }

  function refreshPacks() {
    if (open) refreshRow("voice.packs");
  }

  async function hookVoice() {
    if (voiceHooked) return;
    voiceHooked = true;
    await listen("voice-packs", async () => {
      await loadPacks();
      refreshPacks();
    });
    await listen("voice-pack-done", (event) => {
      const p = event.payload || {};
      const name = T(p.label || p.id);
      if (p.ok) packNote = T("{0} is installed.", name);
      else if (p.error === "cancelled")
        packNote = T(
          "{0} stopped. Download continues from where it stopped.",
          name,
        );
      else packNote = T("{0}: {1}", name, T(p.error || "failed"));
      refreshPacks();
    });
    await listen("voice-test", (event) => {
      testing = false;
      heard = event.payload;
      refreshPacks();
    });
    await listen("voice-state", (event) => {
      if (!testing && !heard?.pending) return;
      const { phase, message, note } = event.payload || {};
      // A clip too short to hear ends with no result and no error.
      if (phase === "idle" && note === "too short") heard = null;
      else if (phase === "error") heard = { error: message };
      else return;
      testing = false;
      refreshPacks();
    });
  }

  function voicePacks() {
    hookVoice().then(async () => {
      if (!packs.length) {
        await loadPacks();
        if (packs.length) refreshPacks();
      }
    });
    const rows = packs.map((p) => {
      const meta = el(
        "div",
        { className: "grow" },
        el(
          "div",
          {},
          el("b", { textContent: T(p.label) }),
          ` · ${size(p.bytes)} · ${p.licence}`,
        ),
        el("div", { className: "desc", textContent: T(p.source) }),
      );
      const act = el("div", { className: "btns" });
      if (p.progress != null) {
        const pct = Math.min(99, Math.floor((p.progress / p.bytes) * 100));
        const cancel = el("button", { textContent: T("Cancel") });
        cancel.onclick = () => invoke("voice_pack_cancel", { id: p.id });
        act.append(
          el("span", { className: "mono", textContent: `${pct} %` }),
          cancel,
        );
      } else if (p.installed) {
        const del = el("button", { textContent: T("Delete") });
        del.onclick = async () => {
          try {
            await invoke("voice_pack_delete", { id: p.id });
            packNote = T("{0} was deleted.", T(p.label));
          } catch (error) {
            packNote = `${error}`;
          }
          await loadPacks();
          refreshPacks();
        };
        act.append(
          el("span", { className: "ok", textContent: T("Installed") }),
          del,
        );
      } else if (p.downloadable) {
        // A stopped download left a part: the button says how much is left.
        const left = p.partial ? Math.max(0, p.bytes - p.partial) : p.bytes;
        const get = el("button", {
          textContent: p.partial
            ? T("Continue ({0} left)", size(left))
            : T("Download {0}", size(p.bytes)),
        });
        get.onclick = async () => {
          packNote = "";
          try {
            await invoke("voice_pack_download", { id: p.id });
          } catch (error) {
            packNote = `${error}`;
            refreshPacks();
          }
        };
        act.append(get);
      }
      return el("div", { className: "pack" }, meta, act);
    });
    const test = el("button", {
      textContent: testing ? T("Stop and show the text") : T("Listen to me"),
      disabled:
        !packs.some((p) => p.installed && p.words) &&
        !["voice.packArabic", "voice.packEnglish"].some((id) =>
          String(S.settingValue(values, id)).startsWith("adopted:"),
        ),
    });
    test.onclick = async () => {
      try {
        if (!testing) {
          heard = null;
          await invoke("voice_test", { on: true });
          testing = true;
        } else {
          // Set first: the result or the error can arrive before the call returns.
          heard = { pending: true };
          testing = false;
          await invoke("voice_test", { on: false });
        }
      } catch (error) {
        testing = false;
        heard = { error: `${error}` };
      }
      refreshPacks();
    };
    const result = el("div", { className: "desc" });
    result.setAttribute("aria-live", "polite");
    if (heard?.pending) result.textContent = T("Turning speech into text…");
    else if (heard?.error) result.textContent = T(heard.error);
    else if (heard)
      result.append(
        el("div", { className: "heard", textContent: heard.text, dir: "auto" }),
        el("div", {
          className: "mono dim",
          textContent: `${heard.language} · ${heard.pack} · ${heard.ms} ms`,
        }),
      );
    return el(
      "div",
      { className: "stack" },
      ...rows,
      packNote ? el("p", { className: "hint", textContent: packNote }) : "",
      el("div", { className: "btns" }, test),
      result,
    );
  }

  // ---------- AI provider (T-348 S1) ----------
  // The Ocean service owns the choice and any key; the app lists, chooses and tests.
  let ai = null; // { selected, providers } from the service, or { error: true }
  let aiNote = "";
  let aiBusy = false;
  const AI_NAMES = {
    claude: "Claude",
    codex: "Codex",
    deepseek: "DeepSeek",
    openrouter: "OpenRouter",
  };
  const aiTyped = {}; // the model text typed per provider, kept across redraws

  async function aiCall(path, method, body) {
    try {
      return await invoke("api", { path, method, body: body ?? null });
    } catch {
      return { ok: false, status: 0, json: null };
    }
  }

  async function loadAi() {
    const reply = await aiCall("/talk/providers", "GET");
    ai = reply.ok && reply.json?.providers ? reply.json : { error: true };
  }

  function refreshAi() {
    if (open) refreshRow("ai.provider");
  }

  function aiProviders() {
    if (!ai) {
      loadAi().then(refreshAi);
      return el("p", { className: "hint", textContent: T("Loading…") });
    }
    if (ai.error) {
      const retry = el("button", { textContent: T("Try again") });
      retry.onclick = () => {
        ai = null;
        refreshAi();
      };
      return el(
        "div",
        { className: "stack" },
        el("p", {
          className: "hint",
          textContent: T("Could not reach Ocean."),
        }),
        el("div", { className: "btns" }, retry),
      );
    }
    const rows = ai.providers.map((p) => {
      const name = AI_NAMES[p.id] || p.id;
      const how = p.needs
        ? T("Uses the key {0} set for Ocean", p.needs)
        : T("Uses its own sign-in");
      const model = el("input", {
        type: "text",
        value: aiTyped[p.id] ?? p.model ?? "",
        placeholder: T("Model (optional)"),
        maxLength: 80,
        dir: "ltr",
        disabled: !p.available,
      });
      model.setAttribute("aria-label", `${name}: ${T("Model (optional)")}`);
      model.oninput = () => {
        aiTyped[p.id] = model.value;
      };
      const use = el("button", {
        textContent: p.selected ? T("Save model") : T("Use this"),
        disabled: !p.available || aiBusy,
      });
      use.onclick = async () => {
        aiBusy = true;
        aiNote = "";
        refreshAi();
        const typed = (aiTyped[p.id] ?? p.model ?? "").trim();
        const reply = await aiCall("/talk/provider", "POST", {
          provider: p.id,
          ...(typed ? { model: typed } : {}),
        });
        aiBusy = false;
        if (reply.ok && reply.json?.providers) {
          ai = reply.json;
          aiNote = T("Now answering with {0}.", name);
        } else {
          aiNote = T("Could not change the provider.");
        }
        refreshAi();
      };
      const status = p.selected
        ? el("span", { className: "ok", textContent: T("In use") })
        : !p.available
          ? el("span", { className: "dim", textContent: T("Not available") })
          : "";
      return el(
        "div",
        { className: "pack" },
        el(
          "div",
          { className: "grow" },
          el("div", {}, el("b", { textContent: name })),
          el("div", { className: "desc", textContent: how }),
          model,
        ),
        el("div", { className: "btns" }, status, use),
      );
    });
    const on = S.settingValue(values, "ai.enabled") !== false;
    const chosen =
      AI_NAMES[ai.selected?.provider] || ai.selected?.provider || "";
    const chip = el("div", {
      className: on ? "ok" : "dim",
      textContent: on ? T("Connected to {0}", chosen) : T("AI is off"),
    });
    chip.setAttribute("aria-live", "polite");
    const test = el("button", {
      textContent: aiBusy ? T("Testing…") : T("Test the chosen provider"),
      disabled: aiBusy || !on,
    });
    test.onclick = async () => {
      aiBusy = true;
      aiNote = "";
      refreshAi();
      const reply = await aiCall("/talk/provider/test", "POST");
      aiBusy = false;
      if (reply.ok && reply.json?.ok)
        aiNote = T("It answered in {0} ms.", reply.json.ms);
      else
        aiNote = T(
          "No answer: {0}",
          reply.json?.reason || reply.json?.error || "?",
        );
      refreshAi();
    };
    const note = el("p", { className: "hint", textContent: aiNote });
    note.setAttribute("aria-live", "polite");
    return el(
      "div",
      { className: "stack" },
      chip,
      ...rows,
      note,
      el("div", { className: "btns" }, test),
    );
  }

  async function loadSnippets() {
    try {
      snippetNames = await invoke("snippets_list");
    } catch {
      snippetNames = [];
    }
  }

  let fontList = null; // a promise of the installed families, loaded once
  function loadFontList() {
    fontList ??= readFontList();
    return fontList;
  }
  async function readFontList() {
    // queryLocalFonts is absent in the macOS webview; the app lists installed families itself.
    let families = [];
    if (typeof globalThis.queryLocalFonts === "function") {
      try {
        const fonts = await globalThis.queryLocalFonts();
        families = [...new Set(fonts.map((f) => f.family))].sort();
      } catch (error) {
        log(`queryLocalFonts failed: ${error}`);
      }
    }
    if (!families.length) {
      try {
        families = await invoke("fonts_list");
      } catch (error) {
        log(`fonts_list failed: ${error}`);
      }
    }
    log(`font list: ${families.length} families`);
    return families;
  }

  // Font field: type to filter, each family drawn in its own face, first row keeps the shipped
  // font. The list is fixed-positioned so the card never clips it.
  function fontPicker(def, value) {
    const input = el("input", {
      type: "text",
      value,
      placeholder: T(def.placeholder || ""),
      maxLength: def.max || 200,
      spellcheck: false,
      autocomplete: "off",
    });
    input.setAttribute("aria-label", T(def.label));
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-expanded", "false");
    input.style.fontFamily = value ? `"${value}", inherit` : "";
    const list = el("div", { className: "fp-list" });
    list.setAttribute("role", "listbox");
    list.hidden = true;
    let items = [];
    let active = -1;
    const commit = (family) => {
      list.hidden = true;
      input.setAttribute("aria-expanded", "false");
      input.value = family;
      if (family !== value) setValue(def.id, family);
    };
    const mark = (i) => {
      active = i;
      for (const [j, n] of items.entries()) n.classList.toggle("on", j === i);
      items[i]?.scrollIntoView({ block: "nearest" });
    };
    const fill = async () => {
      const q = input.value.trim().toLowerCase();
      const families = await loadFontList();
      const hits = families
        .filter((f) => !q || f.toLowerCase().includes(q))
        .slice(0, 200);
      const row = (family, text, cls) => {
        const n = el("div", { className: `fp-item ${cls}`, textContent: text });
        n.setAttribute("role", "option");
        n.dataset.family = family;
        if (family) n.style.fontFamily = `"${family}", inherit`;
        n.onmousedown = (e) => {
          e.preventDefault(); // keep focus in the field
          commit(family);
        };
        return n;
      };
      items = [
        row("", T("Shipped font (default)"), "dflt"),
        ...hits.map((f) => row(f, f, "")),
      ];
      list.replaceChildren(
        ...items,
        ...(hits.length
          ? []
          : [
              el("div", {
                className: "fp-none",
                textContent: T("No installed font matches."),
              }),
            ]),
      );
      const r = input.getBoundingClientRect();
      const below = innerHeight - r.bottom - 12;
      Object.assign(list.style, {
        left: `${r.left}px`,
        width: `${Math.max(r.width, 260)}px`,
        maxHeight: `${Math.max(160, Math.min(300, below > 200 ? below : r.top - 12))}px`,
        top: below > 200 ? `${r.bottom + 4}px` : "",
        bottom: below > 200 ? "" : `${innerHeight - r.top + 4}px`,
      });
      list.hidden = false;
      input.setAttribute("aria-expanded", "true");
      mark(-1);
    };
    input.onfocus = fill;
    input.oninput = fill;
    input.onblur = () => {
      list.hidden = true;
      input.setAttribute("aria-expanded", "false");
      if (input.value.trim() !== value) setValue(def.id, input.value.trim());
    };
    input.onkeydown = (e) => {
      if (list.hidden) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const n = items.length;
        if (e.key === "ArrowDown") mark((active + 1) % n);
        else mark(active <= 0 ? n - 1 : active - 1);
      } else if (e.key === "Enter") {
        e.preventDefault();
        commit(active >= 0 ? items[active].dataset.family : input.value.trim());
      } else if (e.key === "Escape") {
        e.stopPropagation(); // close the list, not the dialog
        list.hidden = true;
        input.setAttribute("aria-expanded", "false");
      }
    };
    pane?.addEventListener(
      "scroll",
      () => {
        if (!list.hidden) input.blur();
      },
      { once: true },
    );
    return el("div", { className: "fp" }, input, list);
  }

  function row(def) {
    const wide =
      def.type === "tokens" ||
      def.type === "snippets" ||
      def.type === "voicepacks" ||
      def.type === "aiprovider" ||
      def.type === "aiclients" ||
      def.type === "aiconnectors" ||
      def.type === "aiskills" ||
      def.type === "memory";
    const undo = el("button", {
      className: "link",
      textContent: T("reset"),
      hidden: !S.isChanged(values, def.id),
    });
    undo.onclick = () => reset(def.id);
    const node = el(
      "div",
      { className: `row${wide ? " wide" : ""}` },
      el(
        "div",
        { className: "meta" },
        el(
          "div",
          { className: "label" },
          dot(def.id),
          el("span", { textContent: T(def.label) }),
          undo,
        ),
        el("div", { className: "desc", textContent: T(def.description) }),
      ),
      el("div", { className: "ctl" }, control(def)),
    );
    node.dataset.id = def.id;
    return node;
  }

  function refreshRow(id) {
    const old = pane?.querySelector(`.row[data-id="${id}"]`);
    if (old) old.replaceWith(row(S.byId[id]));
  }

  // ---------- panel ----------
  function render() {
    if (!panel) return;
    // The side bar picks the page; the header names it. Export, import and reset sit on General.
    panel.dataset.category = query ? "" : category;
    heading.textContent = query
      ? T("Search results")
      : T(S.CATEGORIES.find((c) => c.id === category).label);
    const defs = S.search(query, values, {
      changedOnly,
      category,
      translate: I18N.lang === "en" ? null : T,
    });
    const out = [];
    if (notice) {
      const dismiss = el("button", { textContent: T("Dismiss") });
      dismiss.onclick = () => {
        notice = null;
        invoke("settings_dismiss_notice");
        render();
      };
      out.push(
        el(
          "div",
          { className: "notice" },
          el("span", { textContent: T(notice) }),
          dismiss,
        ),
      );
    }
    if (!defs.length)
      out.push(
        el("p", {
          className: "hint",
          textContent: changedOnly
            ? T("Nothing differs from the defaults.")
            : T("No setting matches."),
        }),
      );
    let section = null;
    let card = null;
    for (const def of defs) {
      if (def.section !== section) {
        section = def.section;
        card = el("div", { className: "card" });
        const reset = el("button", {
          className: "link",
          textContent: T("reset section"),
        });
        const ids = defs.filter((d) => d.section === section).map((d) => d.id);
        reset.hidden = !ids.some((i) => S.isChanged(values, i));
        reset.onclick = async () => {
          const next = { ...values };
          for (const i of ids) delete next[i];
          await replaceAll(next);
        };
        out.push(
          el("h3", {}, el("span", { textContent: T(section) }), reset),
          card,
        );
      }
      card.append(row(def));
    }
    pane.replaceChildren(...out);
  }

  function confirmBar(text, onYes, { yes: yesText, danger = false } = {}) {
    const yes = el("button", {
      className: danger ? "danger solid" : "primary",
      textContent: yesText || T("Apply"),
    });
    const no = el("button", { textContent: T("Cancel") });
    const clear = () => bar.replaceChildren();
    yes.onclick = async () => {
      clear();
      await onYes();
    };
    no.onclick = clear;
    // Shown in the footer in place of its buttons: question, then Cancel, then Apply.
    bar.replaceChildren(
      el("span", { className: "q", textContent: text }),
      no,
      yes,
    );
    no.focus();
  }

  function build() {
    search = el("input", {
      type: "search",
      placeholder: T("Search settings"),
      className: "search",
    });
    search.setAttribute("aria-label", T("Search settings"));
    search.oninput = () => {
      query = search.value;
      render();
    };
    const only = el("input", { type: "checkbox", className: "switch small" });
    only.setAttribute("role", "switch");
    only.onchange = () => {
      changedOnly = only.checked;
      render();
    };
    const exportBtn = el("button", { textContent: T("Export") });
    exportBtn.onclick = async () => {
      try {
        say(T("Exported to {0}", await invoke("settings_export")));
      } catch (error) {
        say(`${error}`);
      }
    };
    const file = el("input", {
      type: "file",
      accept: ".json,application/json",
      hidden: true,
    });
    file.onchange = async () => {
      const f = file.files?.[0];
      file.value = "";
      if (!f) return;
      if (f.size > 500000)
        return say(T("That file is too large to be a settings export."));
      const result = S.parseImport(await f.text());
      if (result.error) return say(T(result.error));
      const n = Object.keys(result.values).length;
      confirmBar(
        result.dropped
          ? T(
              "Replace your settings with {0} from the file ({1} not recognised, ignored)?",
              n,
              result.dropped,
            )
          : T("Replace your settings with {0} from the file?", n),
        async () => {
          await replaceAll(result.values);
          say(T("Imported."));
        },
      );
    };
    const importBtn = el("button", { textContent: T("Import") });
    importBtn.onclick = () => file.click();
    const resetAll = el("button", {
      className: "danger",
      textContent: T("Reset all"),
    });
    resetAll.onclick = () =>
      confirmBar(
        T("Reset every setting to its default?"),
        async () => {
          await replaceAll({});
          say(T("All settings reset."));
        },
        { yes: T("Reset all"), danger: true },
      );

    status = el("span", { className: "status" });
    status.setAttribute("role", "status");
    bar = el("div", { className: "bar" });
    pane = el("main", { className: "pane" });
    heading = el("strong", { className: "title" });
    panel = el(
      "div",
      { id: "settings", hidden: true, dir: I18N.dir() },
      el(
        "div",
        { className: "frame" },
        el(
          "header",
          {},
          heading,
          el("div", { className: "searchbox" }, search),
          el("label", { className: "only" }, only, T("Changed only")),
        ),
        el("div", { className: "body" }, pane),
        el(
          "footer",
          {},
          el("div", { className: "btns" }, exportBtn, importBtn, file),
          status,
          resetAll,
          bar,
        ),
      ),
    );
    // A page beside the dashboard's side bar (T-355): the side bar stays usable.
    panel.classList.add("as-page");
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", T("Settings"));
    document.body.append(panel);
    paintPanelColours();
  }

  // The page starts where the dashboard's side bar ends, which moves when names are hidden.
  function dock() {
    const nav = document
      .getElementById("home")
      ?.shadowRoot?.querySelector(".nav");
    const left = nav ? Math.round(nav.getBoundingClientRect().right) : 0;
    panel.style.left = `${left}px`;
  }
  function toggle(force) {
    const was = open;
    open = typeof force === "boolean" ? force : !open;
    if (open) adoptedVoices = null;
    panel.hidden = !open;
    if (open) {
      dock();
      paintPanelColours();
      render();
      search.focus();
    }
    // The side bar marks Settings as the current page.
    if (was !== open) core.refreshAll();
  }
  window.addEventListener("resize", () => open && dock());
  // Hide names re-renders the side bar inside the dashboard's shadow root: check twice a second.
  setInterval(() => open && dock(), 500);

  // ---------- start ----------
  return {
    async start() {
      const snap = await invoke("settings_get");
      values = S.sanitize(snap.values).values;
      notice = snap.notice;
      await loadSnippets();
      // A theme chosen with the dashboard's THEME chip before settings existed is kept.
      const legacy = core.data.theme;
      if (
        !("appearance.theme" in values) &&
        ["dark", "paper", "contrast"].includes(legacy)
      )
        values["appearance.theme"] = legacy;
      syncLanguage(); // builds the panel
      applyLayers();
      if (values["appearance.theme"] === legacy && legacy)
        invoke("settings_set", { id: "appearance.theme", value: legacy });

      // Shortcuts. Settings is in the dashboard's side nav (core io.openSettings).
      document.addEventListener("keydown", onWindowKey);
      try {
        shortcutState = await invoke("shortcuts_state");
      } catch (error) {
        log(`shortcuts_state: ${error}`);
      }
      await listen("shortcuts-state", (event) => {
        shortcutState = event.payload;
        if (open && !recording) render();
      });
      await listen("open-settings", () => toggle(true));
      // Another window (later) or an import changed the file: adopt it.
      await listen("settings-changed", (event) => {
        const next = S.sanitize(event.payload.values).values;
        if (JSON.stringify(next) === JSON.stringify(values)) return;
        values = next;
        applyLayers();
        titleGear();
        if (!syncLanguage() && open && !recording) render();
      });
      log(
        `settings ready: ${Object.keys(values).length} changed, queryLocalFonts ${typeof globalThis.queryLocalFonts === "function" ? "present" : "absent"}`,
      );
    },
    toggle,
    gearTitle,
    get values() {
      return values;
    },
    // What the onboarding flow needs: store, render controls, translate, follow the language.
    setValue,
    onUserChange: (fn) => {
      hooks.onUserChange = fn;
    },
    setMany,
    control,
    T,
    get lang() {
      return I18N.lang;
    },
    dir: () => I18N.dir(),
    onLanguage: (fn) => listeners.push(fn),
    onAction: (fn) => {
      actionHandler = fn;
    },
    paint: paintPanelColours,
    // The settings pages the dashboard lists under its Settings entry.
    pages: () =>
      S.CATEGORIES.filter((c) => !c.linked).map((c) => ({
        id: c.id,
        label: T(c.label),
        current: c.id === category && !query,
      })),
    openSettings(id) {
      if (id) category = id;
      query = "";
      if (search) search.value = "";
      toggle(true);
    },
    closeSettings: () => toggle(false),
    isOpen: () => open,
    // The shared dashboard's THEME chip changes data.theme: mirror it into the settings.
    followCoreTheme() {
      const t = core.themeOf();
      if (t !== S.settingValue(values, "appearance.theme"))
        setValue("appearance.theme", t);
      // The LETTERS chip in the footer changes the core; the setting follows it.
      const c = core.data.letterCase === "upper" ? "upper" : "sentence";
      if (c !== S.settingValue(values, "appearance.letterCase"))
        setValue("appearance.letterCase", c);
    },
  };
};
