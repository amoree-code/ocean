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

const showBanner = (state) => {
  const banner = document.getElementById("banner");
  const text = BANNERS[state.connection];
  banner.textContent = text ?? "";
  banner.hidden = !text;
};

(async () => {
  const { OceanCore, REFRESH_MS } = window.OceanHome;
  const request = (path, method, body) =>
    invoke("api", { path, method, body: body ?? null });

  let settingsUI;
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
      openSettings: () => settingsUI?.toggle(),
      settingsTitle: () => settingsUI?.gearTitle(),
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

  showBanner(await invoke("hub_state"));
  await listen("hub-state", (event) => showBanner(event.payload));

  // New approvals (S6): the card, a banner or nothing, by setting. Items already waiting at
  // launch are on the dashboard and do not pop up.
  const A = globalThis.OceanApprovals;
  const I18N = globalThis.OceanI18n;
  const seen = new Set();
  const readQueue = async () => {
    const reply = await request("/queue", "GET");
    return reply.ok ? (reply.json?.items ?? []) : null;
  };
  A.fresh(seen, (await readQueue()) ?? []);
  const announce = async () => {
    const items = await readQueue();
    if (!items) return;
    const added = A.fresh(seen, items);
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

  // Server events arrive in bursts; one refresh per quiet second is enough.
  let pending;
  await listen("ocean-event", (event) => {
    if (event.payload?.type === "queue") announce();
    clearTimeout(pending);
    pending = setTimeout(() => core.refreshAll(), 1000);
  });
  log("dashboard ready");
})().catch((e) => log(`js fatal: ${e?.stack || e}`));
