// Ocean Home: Obsidian face of the v3 dashboard.
// The build prepends CSS, ORB, renderHome() and OceanCore (core.js), then appends this file.
// This shell owns only what Obsidian provides: the plugin, the view, the code block, vault reads,
// the keychain token and the API port (bridge/state/api.json). Everything else is OceanCore.
// Rules: the API token is read from the macOS keychain at runtime, never stored or logged.
const {
  Plugin,
  ItemView,
  requestUrl,
  Notice,
  MarkdownRenderChild,
  PluginSettingTab,
  Setting,
} = require("obsidian");
const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const DEFAULT_PORT = 4747;
const VIEW = "ocean-home-view";
const HOME = "Home.md";
const SHARED_MS = 15000;

module.exports = class OceanHome extends Plugin {
  async onload() {
    this.fonts = FONTS.map(({ family, data, weight, unicodeRange }) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const face = new FontFace(family, bytes, { weight, unicodeRange });
      document.fonts.add(face);
      return face;
    });
    this.data = (await this.loadData()) || {};
    this.core = new OceanCore(
      {
        request: (path, method, body) => this.request(path, method, body),
        save: async (data) => {
          await this.saveData(data);
          this.pushShared();
        },
        notify: (text) => new Notice(text),
        openLink: (target) =>
          this.app.workspace.openLinkText(target, "", false),
        isLight: () => document.body.classList.contains("theme-light"),
        tide: true,
        copy: async (text) => {
          await navigator.clipboard.writeText(text);
          new Notice("Copied. Paste it into your assistant.");
        },
        local: (now) => ({
          ...this.vaultTasks(),
          activity: this.vaultActivity(now),
          recent: this.vaultRecent(),
        }),
      },
      this.data,
    );
    this.addSettingTab(new OceanHomeSettings(this.app, this));
    this.registerView(VIEW, (leaf) => new OceanHomeView(leaf, this));
    this.registerMarkdownCodeBlockProcessor("ocean-home", (src, el, ctx) =>
      this.mountBlock(el, ctx),
    );
    this.addCommand({
      id: "open",
      name: "Open Ocean Home",
      callback: () => this.openView(),
    });
    this.addCommand({
      id: "theme",
      name: "Switch Ocean Home theme (auto, dark, paper, contrast)",
      callback: () => this.core.cycleTheme(),
    });
    this.registerEvent(
      this.app.workspace.on("css-change", () => this.core.applyThemeAll()),
    );
    this.addCommand({
      id: "refresh",
      name: "Refresh Ocean Home",
      callback: () => this.core.refreshAll(true),
    });
    this.addCommand({
      id: "edit-note",
      name: "Edit the Home note as text (source)",
      callback: () => this.openRaw(),
    });
    // Home.md opens as the native Ocean Home view instead of a fenced code block.
    this.registerEvent(
      this.app.workspace.on("file-open", (f) => this.takeOver(f)),
    );
    this.app.workspace.onLayoutReady(() =>
      this.app.workspace.getLeavesOfType("markdown").forEach((l) => {
        this.swap(l);
      }),
    );
    this.addRibbonIcon("layout-dashboard", "Open Ocean Home", () =>
      this.openView(),
    );
    this.registerInterval(
      window.setInterval(() => this.core.refreshAll(), REFRESH_MS),
    );
    // Settings shared with the Companion app (T-348 S6): read once the workspace is up, then
    // look for a newer copy every SHARED_MS.
    this.app.workspace.onLayoutReady(() => this.syncShared(true));
    this.registerInterval(
      window.setInterval(() => this.syncShared(false), SHARED_MS),
    );
    const st = document.head.createEl("style", {
      text: ".ocean-home-page .markdown-preview-sizer{max-width:none!important;width:100%!important;padding:0!important;margin:0!important}.ocean-home-page .markdown-preview-view{padding:0!important}.ocean-home-page .markdown-preview-section>div{margin:0!important}.ocean-home-page .cm-sizer{max-width:none!important;width:100%!important;padding:0!important}.ocean-home-page .cm-content{max-width:none!important;width:100%!important;margin:0!important;padding:0!important}.ocean-home-page .cm-contentContainer{max-width:none!important;width:100%!important}.ocean-home-page .cm-embed-block{padding:0!important;border:0!important}.ocean-home-page .inline-title,.ocean-home-page .metadata-container,.ocean-home-page .mod-header{display:none!important}",
    });
    this.register(() => st.remove());
  }

  onunload() {
    for (const face of this.fonts ?? []) document.fonts.delete(face);
    this.app.workspace.detachLeavesOfType(VIEW);
  }

  // ---- settings shared with the app ----------------------------------------
  // The service keeps one copy (GET/POST /settings); `known` is what both sides last agreed on.
  // A read applies what differs; a local change sends only what differs from `known`.
  async syncShared(first) {
    if (this.syncing) return;
    this.syncing = true;
    try {
      const remote = OceanSharedSettings.remoteOf(
        await this.request("/settings"),
      );
      if (!remote || (!first && remote.rev === this.sharedRev)) return;
      this.sharedRev = remote.rev;
      const { pull, push } = OceanSharedSettings.plan({
        local: OceanSharedSettings.fromData(this.data),
        remote: remote.values,
        first,
      });
      this.known = remote.values;
      const ids = Object.keys(pull);
      for (const id of ids)
        OceanSharedSettings.intoData(this.data, id, pull[id]);
      if (ids.length) {
        await this.saveData(this.data);
        this.core.restyle();
      }
      if (Object.keys(push).length) await this.pushShared();
    } finally {
      this.syncing = false;
    }
  }

  async pushShared() {
    if (!this.known) return;
    const S = OceanSharedSettings;
    const local = S.fromData(this.data);
    const changes = S.IDS.filter(
      (id) => JSON.stringify(local[id]) !== JSON.stringify(this.known[id]),
    ).map((id) => ({ id, value: id in local ? local[id] : null }));
    if (!changes.length) return;
    const r = await this.request("/settings", "POST", { changes });
    if (r.ok && typeof r.json?.rev === "number") {
      this.known = local;
      this.sharedRev = r.json.rev;
    }
  }

  // ---- Home.md as a native view ------------------------------------------
  takeOver(f) {
    if (!f || f.path !== HOME) return;
    if (this.raw) {
      this.raw = false;
      return;
    }
    const leaf = this.app.workspace.getMostRecentLeaf();
    if (leaf) this.swap(leaf);
  }

  swap(leaf) {
    if (
      this.data.native === false ||
      leaf?.view?.getViewType?.() !== "markdown" ||
      leaf.view.file?.path !== HOME
    )
      return;
    leaf.setViewState({ type: VIEW, active: true, state: { file: HOME } });
  }

  async openRaw() {
    const f = this.app.vault.getAbstractFileByPath(HOME);
    if (!f) return new Notice("Home.md not found");
    this.raw = true;
    await this.app.workspace.getLeaf("tab").openFile(f);
    this.raw = false;
  }

  async openView() {
    const ex = this.app.workspace.getLeavesOfType(VIEW)[0];
    const leaf = ex || this.app.workspace.getLeaf("tab");
    if (!ex) await leaf.setViewState({ type: VIEW, active: true });
    this.app.workspace.revealLeaf(leaf);
  }

  // ---- api: keychain token + port from the running API's state file -------
  token() {
    if (this._token) return this._token;
    try {
      this._token = execFileSync(
        "security",
        ["find-generic-password", "-s", "ocean-api", "-a", "ocean", "-w"],
        { encoding: "utf8" },
      ).trim();
    } catch {
      this._token = null;
    }
    return this._token;
  }

  // The API writes { port, pid, startedAt } to bridge/state/api.json under the workspace root,
  // which is this vault. Re-read after a failed connection: the API may have restarted elsewhere.
  port() {
    if (this._port) return this._port;
    let p = DEFAULT_PORT;
    try {
      const base = this.app.vault.adapter.getBasePath?.();
      if (base) {
        const v = JSON.parse(
          readFileSync(join(base, "bridge", "state", "api.json"), "utf8"),
        ).port;
        if (Number.isInteger(v) && v > 0 && v < 65536) p = v;
      }
    } catch {}
    this._port = p;
    return p;
  }

  async request(path, method = "GET", body) {
    const token = this.token();
    if (!token) return { ok: false, status: 0, json: null };
    try {
      const r = await requestUrl({
        url: `http://127.0.0.1:${this.port()}${path}`,
        method,
        headers: {
          Authorization: "Bearer " + token,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        throw: false,
      });
      let json = null;
      try {
        json = r.json;
      } catch {}
      return { ok: r.status >= 200 && r.status < 300, status: r.status, json };
    } catch {
      this._port = null;
      return { ok: false, status: 0, json: null };
    }
  }

  // ---- vault reads -------------------------------------------------------
  vaultTasks() {
    const out = [];
    const projects = new Set();
    const done = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      const archived = /\/tasks\/archive\/(?:[^/]+\/){1,3}task\.md$/.test(
        f.path,
      );
      if (
        f.name !== "task.md" ||
        (!archived && !/\/tasks\/[^/]+\/task\.md$/.test(f.path))
      )
        continue;
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
      if (!fm?.id) continue;
      const upd = Date.parse(fm.updated) || f.stat.mtime;
      if (archived && fm.state !== "done") continue;
      (archived ? done : out).push({
        file: f.path,
        id: String(fm.id),
        title: String(fm.title || ""),
        state: String(fm.state || "todo"),
        project: String(fm.project || ""),
        updatedMs: upd,
        path: f.path,
      });
      if (fm.project) projects.add(fm.project);
    }
    done.sort((a, b) => b.updatedMs - a.updatedMs);
    return {
      tasks: out,
      projectCount: projects.size,
      done: done.slice(0, 30),
      doneCount: done.length,
    };
  }

  // The notes touched last, newest first. Task records are the Work page's, not notes to read.
  vaultRecent() {
    return this.app.vault
      .getMarkdownFiles()
      .filter(
        (f) => !/\/tasks\/(?:archive\/)?(?:[^/]+\/)*task\.md$/.test(f.path),
      )
      .sort((a, b) => b.stat.mtime - a.stat.mtime)
      .slice(0, 4)
      .map((f) => ({ path: f.path, name: f.basename, mtime: f.stat.mtime }));
  }

  vaultActivity(now) {
    const day = 864e5;
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    const base = start.getTime();
    const N = 52 * 7;
    const counts = new Array(N).fill(0);
    for (const f of this.app.vault.getMarkdownFiles()) {
      const i = N - 1 - Math.floor((base + day - f.stat.ctime) / day);
      if (i >= 0 && i < N) counts[i]++;
    }
    const total = counts.reduce((a, b) => a + b, 0);
    const max = Math.max(...counts, 1);
    const levels = counts.map((c) =>
      c === 0 ? 0 : Math.min(4, 1 + Math.floor((c / max) * 3.999)),
    );
    let streak = 0;
    for (let i = N - 1; i >= 0 && counts[i] > 0; i--) streak++;
    return {
      levels,
      total,
      streak,
      best: max === 1 && total === 0 ? 0 : max,
      today: counts[N - 1],
    };
  }

  // ---- mounting ------------------------------------------------------------
  mount(container, opts) {
    container.empty();
    return this.core.createMount(
      container.createDiv({ cls: "ocean-home-host" }),
      opts,
    );
  }

  mountBlock(el, ctx) {
    const m = this.mount(el, { fixedHeight: true });
    const child = new MarkdownRenderChild(el);
    child.onunload = () => this.core.destroyMount(m);
    ctx.addChild(child);
    // Live Preview calls the processor while the element is still detached: wait until attached.
    let tries = 0;
    const first = () => {
      if (m.host.isConnected) {
        const vc = m.host.closest(".view-content");
        if (vc) {
          const fit = () => {
            m.host.style.height = Math.max(360, vc.clientHeight - 4) + "px";
          };
          const ro = new ResizeObserver(fit);
          ro.observe(vc);
          fit();
          child.register(() => ro.disconnect());
        }
        this.core.refresh(m);
      } else if (tries++ < 50) window.setTimeout(first, 100);
    };
    first();
  }
};

class OceanHomeView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
  }
  getViewType() {
    return VIEW;
  }
  getDisplayText() {
    return "Ocean Home";
  }
  getIcon() {
    return "layout-dashboard";
  }
  getState() {
    return { file: HOME };
  }
  async setState(state, result) {
    await super.setState(state, result);
  }
  async onOpen() {
    const c = this.contentEl;
    c.empty();
    Object.assign(c.style, { padding: "0", overflow: "hidden" });
    this.m = this.plugin.mount(c, { fixedHeight: false });
    this.plugin.core.refresh(this.m);
  }
  async onClose() {
    if (this.m) this.plugin.core.destroyMount(this.m);
  }
}

// Settings > Ocean Home: the options the Companion app shares (OceanSharedSettings).
class OceanHomeSettings extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }
  display() {
    const { containerEl } = this;
    const S = OceanSharedSettings;
    const core = this.plugin.core;
    const get = (id) => S.fromData(this.plugin.data)[id] ?? S.DEFAULTS[id];
    const set = async (id, value) => {
      S.intoData(this.plugin.data, id, value);
      await core.save();
      core.restyle();
    };
    containerEl.empty();
    containerEl.createEl("p", {
      text: "These options are shared with the Ocean app: a change here shows there, and the other way round.",
      cls: "setting-item-description",
    });
    new Setting(containerEl)
      .setName("Theme")
      .setDesc("Auto follows Obsidian's light or dark mode.")
      .addDropdown((d) => {
        for (const c of S.CHOICES["appearance.theme"]) d.addOption(c, c);
        d.setValue(get("appearance.theme")).onChange((v) =>
          set("appearance.theme", v),
        );
      });
    new Setting(containerEl)
      .setName("Labels")
      .setDesc("Capitals or sentence case. Your own text is never changed.")
      .addDropdown((d) => {
        d.addOption("upper", "Capitals");
        d.addOption("sentence", "Sentence case");
        d.setValue(get("appearance.letterCase")).onChange((v) =>
          set("appearance.letterCase", v),
        );
      });
    new Setting(containerEl)
      .setName("Reduce motion")
      .setDesc("Turn off animations and transitions.")
      .addToggle((t) =>
        t
          .setValue(get("appearance.reduceMotion"))
          .onChange((v) => set("appearance.reduceMotion", v)),
      );
    new Setting(containerEl)
      .setName("Connect to AI")
      .setDesc(
        "Lets the Ocean app talk to an AI. Off stops its talk and approval questions. It does not change anything inside Obsidian.",
      )
      .addToggle((t) =>
        t.setValue(get("ai.enabled")).onChange((v) => set("ai.enabled", v)),
      );
    new Setting(containerEl)
      .setName("Work offline")
      .setDesc(
        "Keeps Ocean on this computer: no model on another machine, no feeds, no link checks. A model that runs here, the queue, tasks and memory keep working.",
      )
      .addToggle((t) =>
        t
          .setValue(get("network.offline"))
          .onChange((v) => set("network.offline", v)),
      );
  }
}
