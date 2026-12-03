// The Settings panel and the theme layers. Rendered from the registry in settings-core.js;
// stores go through the Rust hub (`settings_set`). Every change applies live, there is no Save.
const S = globalThis.OceanSettings;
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
  let gear;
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
  const snippetCss = new Map(); // name -> text, cached per rescan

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
    if (core.data.theme !== theme) {
      core.data.theme = theme;
      core.applyThemeAll();
      for (const m of core.mounts) m.last = ""; // force a repaint so the THEME chip follows
      core.refreshAll();
      core.save();
    }
    // Remove our overrides, read the base theme, then lay the overrides back.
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
    paintPanelColours();
    applyMotion();
    applySnippets();
    for (const m of core.mounts) m.last = "";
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

  // The panel sits outside the dashboard's shadow root: hand it the resolved colours.
  function paintPanelColours() {
    const targets = [panel, document.getElementById("onboarding")].filter(
      Boolean,
    );
    if (!targets.length) return;
    const cs = getComputedStyle(host);
    const map = {
      "--p-ink": "--color-ink",
      "--p-panel": "--color-panel",
      "--p-raised": "--color-raised",
      "--p-paper": "--color-paper",
      "--p-dim": "--color-dim",
      "--p-line": "--color-line",
      "--p-red": "--color-signal-red",
      "--p-ok": "--color-status-ok",
      "--p-warn": "--color-status-warn",
      "--p-hover": "--color-hover",
    };
    for (const node of targets)
      for (const [mine, theirs] of Object.entries(map))
        node.style.setProperty(mine, cs.getPropertyValue(theirs));
  }

  // ---------- storing ----------
  async function setValue(id, raw) {
    const def = S.byId[id];
    const clean = S.coerce(def, raw);
    if (clean === undefined) return;
    if (JSON.stringify(clean) === JSON.stringify(S.settingValue(values, id)))
      return;
    const isDefault = JSON.stringify(clean) === JSON.stringify(def.default);
    if (isDefault) delete values[id];
    else values[id] = clean;
    applyLayers();
    try {
      await invoke("settings_set", { id, value: isDefault ? null : clean });
    } catch (error) {
      say(T("Could not save: {0}", error));
    }
    if (id === "general.language") syncLanguage();
    else refreshRow(id);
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
    if (gear) {
      gear.setAttribute("aria-label", T("Settings"));
      gear.title = T("Settings (⌘,)");
    }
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
        const input = el("input", {
          type: "text",
          value: v,
          placeholder: T(def.placeholder || ""),
          maxLength: def.max || 200,
        });
        input.setAttribute("aria-label", T(def.label));
        if (def.id.startsWith("appearance.font."))
          input.setAttribute("list", "font-list");
        input.onfocus = loadFontList;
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
        button.onclick = () => actionHandler?.(def.action);
        return button;
      }
      case "tokens":
        return tokensEditor(def, v);
      case "snippets":
        return snippetsEditor(def, v);
      default:
        return null;
    }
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

  async function loadSnippets() {
    try {
      snippetNames = await invoke("snippets_list");
    } catch {
      snippetNames = [];
    }
  }

  let fontsLoaded = false;
  async function loadFontList() {
    if (fontsLoaded) return;
    fontsLoaded = true;
    const list = document.getElementById("font-list");
    if (!list) return;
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
    for (const family of families.slice(0, 1000))
      list.append(el("option", { value: family }));
    log(`font list: ${families.length} families`);
  }

  function row(def) {
    const wide = def.type === "tokens" || def.type === "snippets";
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
    renderNav();
  }

  // ---------- panel ----------
  function renderNav() {
    const nav = panel?.querySelector("nav");
    if (!nav) return;
    nav.replaceChildren(
      ...S.CATEGORIES.map((c) => {
        const count = S.REGISTRY.filter(
          (d) => d.category === c.id && !d.hidden && S.isChanged(values, d.id),
        ).length;
        const b = el("button", {
          className: c.id === category && !query ? "on" : "",
          textContent: T(c.label),
        });
        if (count) b.append(el("span", { className: "dot on" }));
        b.onclick = () => {
          category = c.id;
          query = "";
          search.value = "";
          render();
        };
        return b;
      }),
    );
  }

  function render() {
    if (!panel) return;
    renderNav();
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

  function confirmBar(text, onYes) {
    const yes = el("button", { className: "primary", textContent: T("Apply") });
    const no = el("button", { textContent: T("Cancel") });
    const clear = () => bar.replaceChildren();
    yes.onclick = async () => {
      clear();
      await onYes();
    };
    no.onclick = clear;
    bar.replaceChildren(el("span", { textContent: text }), yes, no);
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
    const only = el("input", { type: "checkbox" });
    only.onchange = () => {
      changedOnly = only.checked;
      render();
    };
    const close = el("button", { className: "x", textContent: "×" });
    close.setAttribute("aria-label", T("Close settings"));
    close.onclick = () => toggle(false);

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
      confirmBar(T("Reset every setting to its default?"), async () => {
        await replaceAll({});
        say(T("All settings reset."));
      });

    status = el("span", { className: "status" });
    status.setAttribute("role", "status");
    bar = el("div", { className: "bar" });
    pane = el("main", { className: "pane" });
    panel = el(
      "div",
      { id: "settings", hidden: true, dir: I18N.dir() },
      el(
        "div",
        { className: "frame" },
        el(
          "header",
          {},
          el("strong", { className: "title", textContent: T("Settings") }),
          el("div", { className: "searchbox" }, search),
          el("label", { className: "only" }, only, T("Changed only")),
          close,
        ),
        el("div", { className: "body" }, el("nav"), pane),
        bar,
        el(
          "footer",
          {},
          el("div", { className: "btns" }, exportBtn, importBtn, file),
          status,
          resetAll,
        ),
      ),
    );
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", T("Settings"));
    panel.onclick = (e) => {
      if (e.target === panel) toggle(false);
    };
    document.body.append(panel);
    paintPanelColours();
  }

  function toggle(force) {
    open = typeof force === "boolean" ? force : !open;
    panel.hidden = !open;
    if (open) {
      paintPanelColours();
      render();
      search.focus();
    }
  }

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
      document.body.append(el("datalist", { id: "font-list" }));
      syncLanguage(); // builds the panel
      applyLayers();
      if (values["appearance.theme"] === legacy && legacy)
        invoke("settings_set", { id: "appearance.theme", value: legacy });

      // Header gear and shortcuts.
      gear = el("button", { id: "gear", textContent: "⚙" });
      gear.setAttribute("aria-label", T("Settings"));
      gear.title = T("Settings (⌘,)");
      gear.onclick = () => toggle();
      document.body.append(gear);
      document.addEventListener("keydown", (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === ",") {
          e.preventDefault();
          toggle();
        } else if (e.key === "Escape" && open) {
          toggle(false);
        }
      });
      await listen("open-settings", () => toggle(true));
      // Another window (later) or an import changed the file: adopt it.
      await listen("settings-changed", (event) => {
        const next = S.sanitize(event.payload.values).values;
        if (JSON.stringify(next) === JSON.stringify(values)) return;
        values = next;
        applyLayers();
        if (!syncLanguage() && open) render();
      });
      log(
        `settings ready: ${Object.keys(values).length} changed, queryLocalFonts ${typeof globalThis.queryLocalFonts === "function" ? "present" : "absent"}`,
      );
    },
    toggle,
    get values() {
      return values;
    },
    // What the onboarding flow needs: store, render controls, translate, follow the language.
    setValue,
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
    openSettings(id) {
      if (id) category = id;
      query = "";
      if (search) search.value = "";
      toggle(true);
    },
    closeSettings: () => toggle(false),
    // The shared dashboard's THEME chip changes data.theme: mirror it into the settings.
    followCoreTheme() {
      const t = core.themeOf();
      if (t !== S.settingValue(values, "appearance.theme"))
        setValue("appearance.theme", t);
    },
  };
};
