// The Settings panel and the theme layers. Rendered from the registry in settings-core.js;
// stores go through the Rust hub (`settings_set`). Every change applies live, there is no Save.
const S = globalThis.OceanSettings;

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
    if (!S.settingValue(values, "appearance.reduceMotion")) return;
    const style = el("style", {
      textContent:
        "*,*::before,*::after{animation:none !important;transition:none !important}",
    });
    style.dataset.motion = "1";
    mount.shadow.append(style);
  }

  // The panel sits outside the dashboard's shadow root: hand it the resolved colours.
  function paintPanelColours() {
    if (!panel) return;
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
    for (const [mine, theirs] of Object.entries(map))
      panel.style.setProperty(mine, cs.getPropertyValue(theirs));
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
      say(`Could not save: ${error}`);
    }
    refreshRow(id);
  }
  const reset = (id) => setValue(id, S.byId[id].default);

  async function replaceAll(next) {
    values = next;
    try {
      await invoke("settings_replace", { values: next });
    } catch (error) {
      say(`Could not save: ${error}`);
    }
    applyLayers();
    render();
  }

  function say(text) {
    if (status) status.textContent = text;
  }

  // ---------- rows ----------
  const dot = (id) =>
    el("span", {
      className: `dot${S.isChanged(values, id) ? " on" : ""}`,
      title: "Differs from the default",
    });

  function control(def) {
    const v = S.settingValue(values, def.id);
    switch (def.type) {
      case "toggle": {
        const box = el("input", { type: "checkbox", checked: v });
        box.setAttribute("role", "switch");
        box.setAttribute("aria-label", def.label);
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
              textContent: o.label,
              selected: o.value === v,
            }),
          ),
        );
        select.setAttribute("aria-label", def.label);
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
        range.setAttribute("aria-label", def.label);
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
          placeholder: def.placeholder || "",
          maxLength: def.max || 200,
        });
        input.setAttribute("aria-label", def.label);
        if (def.id.startsWith("appearance.font."))
          input.setAttribute("list", "font-list");
        input.onfocus = loadFontList;
        input.onchange = () => setValue(def.id, input.value);
        return input;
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
      color.setAttribute("aria-label", t.label);
      const text = el("input", {
        type: "text",
        value: eff(t.id),
        maxLength: 7,
      });
      text.setAttribute("aria-label", `${t.label} hex`);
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
        textContent: "reset",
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
          el("span", { textContent: t.label }),
          color,
          text,
          undo,
        ),
      );
    }
    const meter = el("div", { className: "meter" });
    for (const [fg, bg] of S.PAIRS) {
      const r = S.contrast(eff(fg), eff(bg));
      const label = (id) => S.TOKENS.find((t) => t.id === id).label;
      const bad = r !== null && r < 4.5;
      meter.append(
        el(
          "div",
          { className: bad ? "pair bad" : "pair" },
          el("span", { textContent: `${label(fg)} on ${label(bg)}` }),
          el("b", { textContent: r === null ? "?" : `${r.toFixed(2)}:1` }),
          el("em", { textContent: bad ? "fails AA" : "AA ok" }),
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
          textContent: "No .css files in the snippets folder yet.",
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
    const open = el("button", { textContent: "Open snippets folder" });
    open.onclick = async () => {
      try {
        say(`Snippets folder: ${await invoke("snippets_open")}`);
      } catch (error) {
        say(`${error}`);
      }
    };
    const rescan = el("button", { textContent: "Rescan" });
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
    if (!list || typeof globalThis.queryLocalFonts !== "function") return;
    try {
      const fonts = await globalThis.queryLocalFonts();
      const families = [...new Set(fonts.map((f) => f.family))].sort();
      for (const family of families.slice(0, 500))
        list.append(el("option", { value: family }));
    } catch (error) {
      log(`queryLocalFonts failed: ${error}`);
    }
  }

  function row(def) {
    const wide = def.type === "tokens" || def.type === "snippets";
    const undo = el("button", {
      className: "link",
      textContent: "reset",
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
          el("span", { textContent: def.label }),
          undo,
        ),
        el("div", { className: "desc", textContent: def.description }),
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
          (d) => d.category === c.id && S.isChanged(values, d.id),
        ).length;
        const b = el("button", {
          className: c.id === category && !query ? "on" : "",
          textContent: c.label,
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
    const defs = S.search(query, values, { changedOnly, category });
    const out = [];
    if (notice) {
      const dismiss = el("button", { textContent: "Dismiss" });
      dismiss.onclick = () => {
        notice = null;
        invoke("settings_dismiss_notice");
        render();
      };
      out.push(
        el(
          "div",
          { className: "notice" },
          el("span", { textContent: notice }),
          dismiss,
        ),
      );
    }
    if (!defs.length)
      out.push(
        el("p", {
          className: "hint",
          textContent: changedOnly
            ? "Nothing differs from the defaults."
            : "No setting matches.",
        }),
      );
    let section = null;
    for (const def of defs) {
      if (def.section !== section) {
        section = def.section;
        const reset = el("button", {
          className: "link",
          textContent: "reset section",
        });
        const ids = defs.filter((d) => d.section === section).map((d) => d.id);
        reset.hidden = !ids.some((i) => S.isChanged(values, i));
        reset.onclick = async () => {
          const next = { ...values };
          for (const i of ids) delete next[i];
          await replaceAll(next);
        };
        out.push(el("h3", {}, el("span", { textContent: section }), reset));
      }
      out.push(row(def));
    }
    pane.replaceChildren(...out);
  }

  function confirmBar(text, onYes) {
    const yes = el("button", { textContent: "Apply" });
    const no = el("button", { textContent: "Cancel" });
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
      placeholder: "Search settings",
      className: "search",
    });
    search.setAttribute("aria-label", "Search settings");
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
    close.setAttribute("aria-label", "Close settings");
    close.onclick = () => toggle(false);

    const exportBtn = el("button", { textContent: "Export" });
    exportBtn.onclick = async () => {
      try {
        say(`Exported to ${await invoke("settings_export")}`);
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
        return say("That file is too large to be a settings export.");
      const result = S.parseImport(await f.text());
      if (result.error) return say(result.error);
      const n = Object.keys(result.values).length;
      confirmBar(
        `Replace your settings with ${n} from the file${result.dropped ? ` (${result.dropped} not recognised, ignored)` : ""}?`,
        async () => {
          await replaceAll(result.values);
          say("Imported.");
        },
      );
    };
    const importBtn = el("button", { textContent: "Import" });
    importBtn.onclick = () => file.click();
    const resetAll = el("button", { textContent: "Reset all" });
    resetAll.onclick = () =>
      confirmBar("Reset every setting to its default?", async () => {
        await replaceAll({});
        say("All settings reset.");
      });

    status = el("span", { className: "status" });
    status.setAttribute("role", "status");
    bar = el("div", { className: "bar" });
    pane = el("main", { className: "pane" });
    panel = el(
      "div",
      { id: "settings", hidden: true },
      el(
        "div",
        { className: "frame" },
        el(
          "header",
          {},
          el("strong", { textContent: "Settings" }),
          search,
          el("label", { className: "only" }, only, "Changed only"),
          close,
        ),
        el("div", { className: "body" }, el("nav"), pane),
        el(
          "footer",
          {},
          bar,
          el(
            "div",
            { className: "btns" },
            exportBtn,
            importBtn,
            resetAll,
            file,
          ),
          status,
        ),
      ),
    );
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", "Settings");
    panel.onclick = (e) => {
      if (e.target === panel) toggle(false);
    };
    document.body.append(el("datalist", { id: "font-list" }), panel);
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
      build();
      applyLayers();
      if (values["appearance.theme"] === legacy && legacy)
        invoke("settings_set", { id: "appearance.theme", value: legacy });

      // Header gear and shortcuts.
      const gear = el("button", { id: "gear", textContent: "⚙" });
      gear.setAttribute("aria-label", "Settings");
      gear.title = "Settings (⌘,)";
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
        if (open) render();
      });
      log(
        `settings ready: ${Object.keys(values).length} changed, queryLocalFonts ${typeof globalThis.queryLocalFonts === "function" ? "present" : "absent"}`,
      );
    },
    toggle,
    get values() {
      return values;
    },
    // The shared dashboard's THEME chip changes data.theme: mirror it into the settings.
    followCoreTheme() {
      const t = core.themeOf();
      if (t !== S.settingValue(values, "appearance.theme"))
        setValue("appearance.theme", t);
    },
  };
};
