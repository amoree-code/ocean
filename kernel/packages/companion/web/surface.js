// What the summon bar and the approval card share: the Tauri bridge, the theme and the
// language from the settings store, kept in step when Settings changes them. Thin like the
// dashboard: the token stays in Rust, every call goes through `api`.
(() => {
  const { invoke } = window.__TAURI__.core;
  const { listen } = window.__TAURI__.event;
  const S = globalThis.OceanSettings;
  const I18N = globalThis.OceanI18n;

  const log = (line) => invoke("log_line", { line: String(line) });
  window.addEventListener("error", (e) => log(`js error: ${e.message}`));
  window.addEventListener("unhandledrejection", (e) =>
    log(`js rejection: ${e.reason}`),
  );

  let values = {};
  const listeners = [];
  const get = (id) => S.settingValue(values, id);

  function apply() {
    const theme = get("appearance.theme");
    const light = matchMedia("(prefers-color-scheme: light)").matches;
    document.documentElement.dataset.theme =
      theme === "auto" ? (light ? "paper" : "dark") : theme;
    I18N.setLang(get("general.language"));
    document.documentElement.lang = I18N.lang;
    document.documentElement.dir = I18N.dir();
    document.documentElement.classList.toggle(
      "reduce-motion",
      !!get("appearance.reduceMotion"),
    );
    for (const fn of listeners) fn();
  }

  async function start() {
    values = S.sanitize((await invoke("settings_get"))?.values ?? {}).values;
    apply();
    await listen("settings-changed", (event) => {
      values = S.sanitize(event.payload.values).values;
      apply();
    });
    matchMedia("(prefers-color-scheme: light)").addEventListener(
      "change",
      apply,
    );
  }

  const el = (tag, props = {}, ...kids) => {
    const node = Object.assign(document.createElement(tag), props);
    for (const k of kids) if (k != null) node.append(k);
    return node;
  };

  globalThis.OceanSurface = {
    invoke,
    listen,
    log,
    get,
    start,
    el,
    T: (text, ...args) => I18N.T(text, ...args),
    onChange: (fn) => listeners.push(fn),
    request: (path, method, body) =>
      invoke("api", { path, method, body: body ?? null }),
    hide: (label) => invoke("window_hide", { label }),
  };
})();
