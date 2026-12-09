// The dashboard window. Thin by design: the Rust hub owns the token, the port and the event
// stream. This page asks it for data (`api`) and re-renders when it says something changed.
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

const log = (message) => invoke("log_line", { line: String(message) });
window.addEventListener("error", (e) => log(`js error: ${e.message}`));
window.addEventListener("unhandledrejection", (e) =>
  log(`js rejection: ${e.reason}`),
);

const BANNERS = {
  no_token:
    "No Ocean API token in the keychain. Start the Ocean service once, then reopen this window.",
  offline: "The Ocean service is not reachable. Retrying.",
};

// The AI switch (T-348 S2): the dashboard says so while AI is off, unless a connection problem
// needs the banner more.
let aiOn = true;
let lastState = { connection: "live" };
const showBanner = (state) => {
  lastState = state ?? lastState;
  const banner = document.getElementById("banner");
  const text =
    BANNERS[lastState.connection] ??
    (aiOn
      ? null
      : globalThis.OceanI18n.T("AI is off. Talk and agents will not run."));
  banner.textContent = text ?? "";
  banner.hidden = !text;
};

(async () => {
  const { OceanCore, REFRESH_MS } = window.OceanHome;
  const request = (path, method, body) =>
    invoke("api", { path, method, body: body ?? null });

  let settingsUI;
  const keys = (id) =>
    settingsUI
      ? globalThis.OceanHome.keyLabel(
          globalThis.OceanSettings.settingValue(settingsUI.values, id),
        )
      : "";
  let overview = { tasks: [], projectCount: 0, activity: null };
  const loadOverview = async () => {
    const reply = await request("/overview", "GET");
    if (reply.ok && reply.json) overview = reply.json;
  };
  await loadOverview();
  setInterval(loadOverview, 60000);

  const core = new OceanCore(
    {
      request,
      save: async (data) => {
        await invoke("store_save", { data });
        settingsUI?.followCoreTheme();
      },
      notify: () => {},
      // Opening links from the dashboard is not wired yet.
      openLink: (target) => log(`openLink not wired: ${target}`),
      isLight: () => matchMedia("(prefers-color-scheme: light)").matches,
      local: () => overview,
      refreshLocal: async () => {
        await loadOverview();
        core.refreshAll();
      },
      openUrl: (url) =>
        invoke("open_url", { url }).catch((e) => log(`open_url: ${e}`)),
      files: true,
      // Recording runs `minutes` from the app, which holds the microphone permission.
      meetings: {
        status: () => invoke("meeting_status"),
        record: () => invoke("meeting_record"),
        stop: () => invoke("meeting_stop"),
      },
      // The app's own Home and side bar. Ask opens the summon bar.
      app: {
        ask: (text) => invoke("summon_open", { text: text || "" }),
        askKeys: () => keys("shortcuts.summon"),
        talkKeys: () => keys("shortcuts.pushToTalk"),
      },
      // Settings is a page beside the side bar, not a dialog (T-355).
      openSettings: (category) => settingsUI?.openSettings(category),
      closeSettings: () => settingsUI?.closeSettings(),
      settingsOpen: () => !!settingsUI?.isOpen(),
      settingsTitle: () => settingsUI?.gearTitle(),
      settingsPages: () => settingsUI?.pages(),
    },
    (await invoke("store_load")) || {},
  );

  const mount = core.createMount(document.getElementById("home"), {
    fixedHeight: false,
  });
  settingsUI = globalThis.OceanSettingsUI({ invoke, listen, core, mount, log });
  await settingsUI.start();
  const onboarding = globalThis.OceanOnboardingUI({
    invoke,
    ui: settingsUI,
    log,
  });
  // First run, or a setup left half done: open at the stored step.
  if (globalThis.OceanOnboarding.needsOnboarding(settingsUI.values))
    onboarding.open();
  // The page is on screen: tell the watchdog before the first (slow) refresh.
  await invoke("mounted");
  await core.refresh(mount);
  setInterval(() => core.refreshAll(), REFRESH_MS);

  // Theme, letters, reduced motion and the AI switch are shared with the Obsidian plugin through
  // the service (T-348 S6): read at start, on focus and on a timer; send what the owner changes.
  const sync = globalThis.OceanSettingsSync.create({
    shared: globalThis.OceanSharedSettings,
    request,
    values: () => settingsUI.values,
    // null means the other face reset it: back to this registry's default.
    apply: (id, value) =>
      settingsUI.setValue(
        id,
        value === null ? globalThis.OceanSettings.byId[id].default : value,
        { remote: true },
      ),
    log,
  });
  settingsUI.onUserChange((id) => {
    if (globalThis.OceanSharedSettings.IDS.includes(id)) sync.pushChanges();
  });
  sync.pull();
  setInterval(() => sync.pull(), sync.POLL_MS);
  window.addEventListener("focus", () => sync.pull());

  aiOn = settingsUI.values?.["ai.enabled"] !== false;
  showBanner(await invoke("hub_state"));
  await listen("hub-state", (event) => showBanner(event.payload));
  await listen("settings-changed", (event) => {
    aiOn = event.payload?.values?.["ai.enabled"] !== false;
    showBanner();
  });

  // New approvals (S6): the card, a banner or nothing, by setting. Items already waiting at
  // launch are on the dashboard and do not pop up.
  const A = globalThis.OceanApprovals;
  const I18N = globalThis.OceanI18n;
  // The queue comes from the hub (hub-lists), which reads it once for every window.
  const memo = { seen: new Set(), primed: false };
  const announce = async (added) => {
    if (!added.length) return;
    const get = (id) =>
      globalThis.OceanSettings.settingValue(settingsUI.values, id);
    const where = A.route(get, new Date());
    log(`approvals: ${added.length} new, shown as ${where}`);
    if (where === "card") await invoke("card_show", { focus: false });
    else if (where === "banner")
      await invoke("notify_banner", {
        title: I18N.T("Ocean needs you"),
        body: I18N.T(
          "{0}. Open Ocean to approve or reject.",
          A.describe(added[0]).title,
        ),
      }).catch((e) => log(`banner: ${e}`));
  };

  await listen("hub-lists", (event) =>
    announce(A.arrivals(memo, event.payload?.queue)),
  );
  A.arrivals(memo, (await invoke("hub_lists"))?.queue);

  // Server events arrive in bursts; one refresh per quiet second is enough.
  let pending;
  await listen("ocean-event", () => {
    clearTimeout(pending);
    pending = setTimeout(() => core.refreshAll(), 1000);
  });
  log("dashboard ready");
})().catch((e) => log(`js fatal: ${e?.stack || e}`));
