// Ocean Home: Obsidian face of the v3 dashboard.
// The build (build/obsidian.mjs) prepends CSS, EYE and renderHome(), then appends this file.
// Rules: the API token is read from the macOS keychain at runtime, never stored or logged.
// Tasks, projects and activity come from the vault; everything else comes from the local API.
const {
  Plugin,
  ItemView,
  requestUrl,
  Notice,
  MarkdownRenderChild,
} = require("obsidian");
const { execFileSync } = require("node:child_process");

const API = "http://127.0.0.1:4747";
const REFRESH_MS = 30000;
const SLOW_MS = 90000;
const VIEW = "ocean-home-view";
const HOME = "Home.md";

module.exports = class OceanHome extends Plugin {
  async onload() {
    this.data = (await this.loadData()) || {};
    this.mounts = new Set();
    this.slow = {};
    this.slowAt = 0;
    this.slowBusy = false;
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
      callback: () => this.cycleTheme(),
    });
    this.registerEvent(
      this.app.workspace.on("css-change", () => {
        for (const m of this.mounts) this.applyTheme(m);
      }),
    );
    this.addCommand({
      id: "refresh",
      name: "Refresh Ocean Home",
      callback: () => this.refreshAll(true),
    });
    this.addCommand({
      id: "customize",
      name: "Customize Ocean Home layout",
      callback: async () => {
        await this.openView();
        const m = [...this.mounts].find((x) => x.host.isConnected);
        if (m) {
          m.edit = { confirm: false };
          this.refresh(m);
        }
      },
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
      window.setInterval(() => this.refreshAll(), REFRESH_MS),
    );
    const st = document.head.createEl("style", {
      text: ".ocean-home-page .markdown-preview-sizer{max-width:none!important;width:100%!important;padding:0!important;margin:0!important}.ocean-home-page .markdown-preview-view{padding:0!important}.ocean-home-page .markdown-preview-section>div{margin:0!important}.ocean-home-page .cm-sizer{max-width:none!important;width:100%!important;padding:0!important}.ocean-home-page .cm-content{max-width:none!important;width:100%!important;margin:0!important;padding:0!important}.ocean-home-page .cm-contentContainer{max-width:none!important;width:100%!important}.ocean-home-page .cm-embed-block{padding:0!important;border:0!important}.ocean-home-page .inline-title,.ocean-home-page .metadata-container,.ocean-home-page .mod-header{display:none!important}",
    });
    this.register(() => st.remove());
  }

  onunload() {
    this.app.workspace.detachLeavesOfType(VIEW);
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

  async saveLayout(L) {
    this.data.layout = L;
    await this.saveData(this.data);
  }

  async openView() {
    const ex = this.app.workspace.getLeavesOfType(VIEW)[0];
    const leaf = ex || this.app.workspace.getLeaf("tab");
    if (!ex) await leaf.setViewState({ type: VIEW, active: true });
    this.app.workspace.revealLeaf(leaf);
  }

  // ---- api ---------------------------------------------------------------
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

  async api(path, method = "GET", body) {
    const r = await this.apiRaw(path, method, body);
    // The API allows 120 reads a minute: when throttled or briefly down, keep showing the last good answer.
    this.good ||= {};
    if (method === "GET") {
      if (r.ok) this.good[path] = r;
      else if ((r.status === 429 || r.status === 0) && this.good[path])
        return this.good[path];
    }
    return r;
  }

  async apiRaw(path, method = "GET", body) {
    const token = this.token();
    if (!token) return { ok: false, status: 0, json: null };
    try {
      const r = await requestUrl({
        url: API + path,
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
      return { ok: false, status: 0, json: null };
    }
  }

  // ---- model -------------------------------------------------------------
  vaultTasks() {
    const out = [];
    const projects = new Set();
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (f.name !== "task.md" || !/\/tasks\/[^/]+\/task\.md$/.test(f.path))
        continue;
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
      if (!fm?.id) continue;
      const upd = Date.parse(fm.updated) || f.stat.mtime;
      out.push({
        id: String(fm.id),
        title: String(fm.title || ""),
        state: String(fm.state || "todo"),
        project: String(fm.project || ""),
        updatedMs: upd,
        path: f.path,
      });
      if (fm.project) projects.add(fm.project);
    }
    return { tasks: out, projectCount: projects.size };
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

  // All views share one fetch: N open views must not multiply API calls.
  model() {
    if (this._model && Date.now() - this._modelAt < 4000) return this._model;
    this._modelAt = Date.now();
    this._model = this.buildModel();
    this._model.catch(() => {
      this._modelAt = 0;
    });
    return this._model;
  }

  async buildModel() {
    const now = Date.now();
    const t0 = Date.now();
    const status = await this.api("/status");
    const apiMs = status.ok ? Date.now() - t0 : null;
    const [queue, actions, rules, pause, profiles, runs, schedule] =
      await Promise.all([
        this.api("/queue"),
        this.api("/actions"),
        this.api("/rules"),
        this.api("/pause"),
        this.api("/profiles"),
        this.api("/runs"),
        this.api("/schedule"),
      ]);
    const costDay = this.slow.costDay || { ok: false };
    const costClient = this.slow.costClient || { ok: false };
    const { tasks, projectCount } = this.vaultTasks();

    let cost = null;
    if (costDay.ok) {
      const byKey = Object.fromEntries(
        (costDay.json.groups || []).map((g) => [g.key, g.cost]),
      );
      const days = [];
      for (let i = 13; i >= 0; i--) {
        const d = new Date(now - i * 864e5);
        const k =
          d.getFullYear() +
          "-" +
          String(d.getMonth() + 1).padStart(2, "0") +
          "-" +
          String(d.getDate()).padStart(2, "0");
        days.push({ key: k, cost: byKey[k] || 0 });
      }
      cost = {
        pricesAsOf: costDay.json.pricesAsOf,
        requests: costDay.json.total?.requests ?? 0,
        days,
        byClient: costClient.ok
          ? (costClient.json.groups || []).map((g) => ({
              key: g.key,
              cost: g.cost,
            }))
          : [],
      };
    }
    return {
      now,
      apiMs,
      status: status.ok ? status.json : null,
      health: this.slow.health?.ok ? this.slow.health.json : null,
      healthPending: !this.slow.health,
      costPending: !this.slow.costDay,
      queue: queue.ok ? queue.json : null,
      actions: actions.ok ? actions.json : null,
      rules: rules.ok ? rules.json : null,
      pause: pause.ok ? pause.json : null,
      runs: runs.ok ? runs.json : null,
      profiles: profiles.ok ? profiles.json.profiles : [],
      activeProfile: null,
      schedule: schedule.ok ? schedule.json.items : null,
      cap: this.data.cap ?? null,
      cost,
      tasks,
      projectCount,
      activity: this.vaultActivity(now),
    };
  }

  // ---- mounting: a shadow root that fills its container, no iframe, real pixel sizes ----
  createMount(container, { fixedHeight }) {
    container.empty();
    const host = container.createDiv({ cls: "ocean-home-host" });
    host.style.cssText =
      "display:block;width:100%;" +
      (fixedHeight ? "height:70vh;" : "height:100%;");
    const shadow = host.attachShadow({ mode: "open" });
    shadow.appendChild(
      Object.assign(document.createElement("style"), { textContent: CSS }),
    );
    const root = document.createElement("div");
    root.style.height = "100%";
    shadow.appendChild(root);
    const m = { host, shadow, root, last: "", seq: 0 };
    this.applyTheme(m);
    shadow.addEventListener("click", (e) => this.onClick(e, m));
    shadow.addEventListener("pointerdown", (e) => this.onDown(e, m));
    shadow.addEventListener("dblclick", (e) => {
      const z = e.target.closest?.(".rz");
      if (z) this.lay("hauto", z.dataset.id);
    });
    this.mounts.add(m);
    return m;
  }

  destroyMount(m) {
    this.mounts.delete(m);
  }

  themeOf() {
    const t = this.data.theme;
    return t === "dark" || t === "paper" || t === "contrast" ? t : "auto";
  }
  applyTheme(m) {
    const t = this.themeOf();
    m.host.setAttribute(
      "data-theme",
      t === "auto"
        ? document.body.classList.contains("theme-light")
          ? "paper"
          : "dark"
        : t,
    );
  }
  async cycleTheme() {
    const order = ["auto", "dark", "paper", "contrast"];
    this.data.theme = order[(order.indexOf(this.themeOf()) + 1) % order.length];
    await this.saveData(this.data);
    for (const m of this.mounts) {
      this.applyTheme(m);
      m.last = "";
    }
    this.refreshAll();
  }
  async viewModel() {
    return { ...(await this.model()), theme: this.themeOf() };
  }

  mountBlock(el, ctx) {
    const m = this.createMount(el, { fixedHeight: true });
    const child = new MarkdownRenderChild(el);
    child.onunload = () => this.destroyMount(m);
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
        this.refresh(m);
      } else if (tries++ < 50) window.setTimeout(first, 100);
    };
    first();
  }

  // Re-render only when the markup changed, and keep every panel's scroll position.
  paint(m, html) {
    if (html === m.last) return;
    // Never repaint under a drag or while a template name is being typed.
    if (m.drag || m.shadow.activeElement?.tagName === "INPUT") return;
    const keep = {};
    m.root.querySelectorAll("[data-k]").forEach((e) => {
      keep[e.dataset.k] = [e.scrollTop, e.scrollLeft];
    });
    const cols = [...m.root.querySelectorAll(".main,.col")].map(
      (e) => e.scrollTop,
    );
    m.root.innerHTML = html;
    m.last = html;
    m.root.querySelectorAll("[data-k]").forEach((e) => {
      const s = keep[e.dataset.k];
      if (s) {
        e.scrollTop = s[0];
        e.scrollLeft = s[1];
      }
    });
    [...m.root.querySelectorAll(".main,.col")].forEach((e, i) => {
      if (cols[i]) e.scrollTop = cols[i];
    });
  }

  async refresh(m) {
    if (!m.host.isConnected) return;
    const seq = ++m.seq;
    try {
      const html = renderHome(
        await this.viewModel(),
        this.data.layout,
        m.edit,
        this.data.templates,
      );
      if (seq === m.seq) this.paint(m, html);
    } catch (err) {
      console.error("ocean-home render failed", err);
      m.root.textContent =
        "OCEAN HOME FAILED: " + String((err && err.message) || err);
      m.last = "";
    }
    this.loadSlow();
  }

  refreshAll(force = false) {
    if (force) this.slowAt = 0;
    for (const m of [...this.mounts]) this.refresh(m);
  }

  // /health (doctor) and /cost take seconds: paint first, fetch them in the background, repaint once.
  async loadSlow() {
    if (this.slowBusy || Date.now() - this.slowAt < SLOW_MS) return;
    this.slowBusy = true;
    try {
      const [health, costDay, costClient] = await Promise.all([
        this.api("/health"),
        this.api("/cost?by=day&days=14"),
        this.api("/cost?by=client&days=7"),
      ]);
      this.slow = { health, costDay, costClient };
      this.slowAt = Date.now();
      this._model = null;
      for (const m of [...this.mounts]) this.paintNow(m);
    } finally {
      this.slowBusy = false;
    }
  }

  async paintNow(m) {
    if (!m.host.isConnected) return;
    try {
      this.paint(
        m,
        renderHome(
          await this.viewModel(),
          this.data.layout,
          m.edit,
          this.data.templates,
        ),
      );
    } catch (e) {
      console.error("ocean-home", e);
    }
  }

  // ---- clicks inside the shadow root ---------------------------------------
  async lay(op, id, arg) {
    await this.saveLayout(layoutOp(this.data.layout, op, id, arg));
    for (const m of this.mounts) m.last = "";
    this.refreshAll();
  }

  // Panel pixel height as drawn (a row of two halves counts as one).
  boxOf(m, id) {
    const el = m.root.querySelector(`.pn[data-id="${id}"]`);
    return el && (el.closest(".row") || el);
  }

  onDown(e, m) {
    if (!m.edit) return;
    const t = e.target;
    const rz = t.closest?.(".rz"),
      cd = t.closest?.(".cdiv"),
      gr = !t.closest?.(".hx") && t.closest?.("[data-grab]");
    if (!rz && !cd && !gr) return;
    e.preventDefault();
    const h = rz || cd || gr;
    try {
      h.setPointerCapture(e.pointerId);
    } catch {}
    const x0 = e.clientX,
      y0 = e.clientY;
    const end = (mv, up) => {
      h.removeEventListener("pointermove", mv);
      h.removeEventListener("pointerup", up);
      h.removeEventListener("pointercancel", up);
    };
    const main = m.root.querySelector(".main");
    if (rz) {
      const id = rz.dataset.id,
        L = normLayout(this.data.layout),
        q = L.p[id],
        left = rz.classList.contains("l");
      const box = this.boxOf(m, id),
        pn = m.root.querySelector(`.pn[data-id="${id}"]`),
        row = pn.closest(".row");
      const h0 = box.getBoundingClientRect().height,
        colEl = pn.closest(".col"),
        cw = colEl.getBoundingClientRect().width;
      const kids = row ? [...row.children].map((c) => c.dataset.id) : [id];
      const fr0 = kids.map((k) => L.p[k].fr),
        pw = row ? row.getBoundingClientRect().width : 0;
      const mine = kids.indexOf(id);
      let hh = h0,
        dx = 0,
        moved = false,
        fr = fr0,
        w = [...L.colW];
      m.drag = true;
      pn.classList.add("live");
      box.style.setProperty("--h", h0 + "px");
      box.classList.add("sz");
      const mv = (ev) => {
        dx = ev.clientX - x0;
        moved = true;
        hh = Math.max(90, h0 + ev.clientY - y0);
        box.style.setProperty("--h", hh + "px");
        if (row) {
          const t = fr0[0] + fr0[1],
            share0 = fr0[mine] / t;
          const share = Math.min(
            0.75,
            Math.max(0.25, share0 + (left ? -dx : dx) / pw),
          );
          fr =
            mine === 0
              ? [share * t, (1 - share) * t]
              : [(1 - share) * t, share * t];
          row.style.setProperty(
            "--cols",
            fr.map((v) => `minmax(0,${v.toFixed(3)}fr)`).join(" "),
          );
        } else if (q.col === 0 || q.col === 2) {
          if (q.col === 0) w[0] = L.colW[0] + dx;
          else w[1] = L.colW[1] - dx;
          w = w.map((v) => Math.min(560, Math.max(200, v)));
          main.style.setProperty("--w0", w[0] + "px");
          main.style.setProperty("--w1", w[1] + "px");
        }
      };
      const up = async () => {
        end(mv, up);
        m.drag = false;
        if (!moved) {
          pn.classList.remove("live");
          return;
        }
        if (Math.abs(hh - h0) >= 3) await this.lay("seth", id, hh);
        if (row && Math.abs(dx) >= 3) await this.lay("setfr", id, fr);
        else if (!row && q.col === 1 && Math.abs(dx) >= cw * 0.2)
          await this.lay("setspan", id, dx > 0 === !left ? 2 : 1);
        else if (!row && (q.col === 0 || q.col === 2) && Math.abs(dx) >= 3)
          await this.lay("colw", "", w);
        else {
          for (const mm of this.mounts) mm.last = "";
          this.refreshAll();
        }
      };
      h.addEventListener("pointermove", mv);
      h.addEventListener("pointerup", up);
      h.addEventListener("pointercancel", up);
    } else if (cd) {
      const L = normLayout(this.data.layout),
        r = cd.dataset.c === "1";
      let w = [...L.colW];
      m.drag = true;
      const mv = (ev) => {
        const dx = ev.clientX - x0;
        w = r ? [L.colW[0], L.colW[1] - dx] : [L.colW[0] + dx, L.colW[1]];
        w = w.map((v) => Math.min(560, Math.max(200, v)));
        main.style.setProperty("--w0", w[0] + "px");
        main.style.setProperty("--w1", w[1] + "px");
      };
      const up = () => {
        end(mv, up);
        m.drag = false;
        this.lay("colw", "", w);
      };
      h.addEventListener("pointermove", mv);
      h.addEventListener("pointerup", up);
      h.addEventListener("pointercancel", up);
    } else {
      // Move a whole panel: drag its title, drop it on any column, a red line shows where it lands.
      const id = gr.dataset.grab,
        src = m.root.querySelector(`.pn[data-id="${id}"]`);
      let started = false,
        ghost,
        bar,
        drop = null;
      const mv = (ev) => {
        if (!started) {
          if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
          started = true;
          m.drag = true;
          m.root.querySelector(".oh").classList.add("dragging");
          src.classList.add("src");
          ghost = document.createElement("div");
          ghost.className = "ghost";
          ghost.textContent = (PANELS[id]?.name || id).toUpperCase();
          bar = document.createElement("div");
          bar.className = "drop";
          m.root.append(ghost, bar);
        }
        ghost.style.left = ev.clientX + 12 + "px";
        ghost.style.top = ev.clientY + 8 + "px";
        const cols = [...m.root.querySelectorAll(".col")];
        const col =
          cols.find((c) => {
            const r = c.getBoundingClientRect();
            return ev.clientX >= r.left && ev.clientX < r.right;
          }) || cols[cols.length - 1];
        cols.forEach((c) => {
          c.classList.toggle("over", c === col);
        });
        const boxes = [...col.children].filter(
          (c) =>
            c !== src &&
            c.querySelector?.("[data-id]") !== src &&
            !(c.dataset.id === id),
        );
        // a row of two counts as one drop slot, targeted by its first panel
        const slots = boxes
          .map((el) => ({
            el,
            id: (el.classList.contains("row") ? el.firstElementChild : el)
              .dataset.id,
          }))
          .filter((x) => x.id !== id);
        const cr = col.getBoundingClientRect();
        let before = null,
          y = cr.top + 8;
        for (const sl of slots) {
          const r = sl.el.getBoundingClientRect();
          if (ev.clientY < r.top + r.height / 2) {
            before = sl.id;
            y = r.top - 6;
            break;
          }
          y = r.bottom + 6;
        }
        drop = { col: +col.dataset.c, before };
        Object.assign(bar.style, {
          left: cr.left + 10 + "px",
          width: cr.width - 20 + "px",
          top: y + "px",
        });
      };
      const up = async () => {
        end(mv, up);
        if (!started) return;
        m.drag = false;
        ghost.remove();
        bar.remove();
        if (drop) await this.lay("moveto", id, drop);
        else {
          for (const mm of this.mounts) mm.last = "";
          this.refreshAll();
        }
      };
      h.addEventListener("pointermove", mv);
      h.addEventListener("pointerup", up);
      h.addEventListener("pointercancel", up);
    }
  }

  async onClick(e, m) {
    const lo = e.target.closest?.("[data-lo]");
    if (lo) {
      const op = lo.dataset.lo,
        id = lo.dataset.id;
      if (op === "theme") return this.cycleTheme();
      if (op === "edit") {
        m.edit = { confirm: false };
        m.last = "";
        return this.refresh(m);
      }
      if (op === "done") {
        m.edit = null;
        m.last = "";
        return this.refresh(m);
      }
      if (op === "resetall" && !m.edit?.confirm) {
        m.edit = { confirm: true };
        m.last = "";
        return this.refresh(m);
      }
      if (op === "tapply") {
        const k = id.slice(2),
          L = id.startsWith("b:")
            ? TEMPLATES.find((t) => t.id === k)?.layout
            : this.data.templates?.[k];
        if (!L) return;
        m.edit = { confirm: false };
        await this.saveLayout(JSON.parse(JSON.stringify(normLayout(L))));
        for (const mm of this.mounts) mm.last = "";
        return this.refreshAll();
      }
      if (op === "tsave") {
        const name = (m.shadow.querySelector("input.tn")?.value || "")
          .trim()
          .slice(0, 24);
        if (!name) {
          new Notice("Type a name for the template first");
          return;
        }
        if (
          TEMPLATES.some((t) => t.name.toLowerCase() === name.toLowerCase())
        ) {
          new Notice("That name is used by a built-in template");
          return;
        }
        this.data.templates = {
          ...(this.data.templates || {}),
          [name]: JSON.parse(JSON.stringify(normLayout(this.data.layout))),
        };
        await this.saveData(this.data);
        new Notice("Saved template: " + name);
        for (const mm of this.mounts) mm.last = "";
        return this.refreshAll();
      }
      if (op === "tdel") {
        const t = { ...(this.data.templates || {}) };
        delete t[id.slice(2)];
        this.data.templates = t;
        await this.saveData(this.data);
        for (const mm of this.mounts) mm.last = "";
        return this.refreshAll();
      }
      if (op === "resetall") m.edit = { confirm: false };
      const arg =
        op === "hm" || op === "hp"
          ? this.boxOf(m, id)?.getBoundingClientRect().height
          : undefined;
      return this.lay(op, id, arg);
    }
    if (m.edit) return;
    const t = e.target.closest?.("[data-act],[data-open]");
    if (!t) return;
    const call = async (path, label) => {
      const r = await this.api(path, "POST", {});
      new Notice(
        r.ok
          ? label + ": done"
          : label + " failed (" + (r.json?.error || r.status || "no API") + ")",
      );
      this.refreshAll();
    };
    const id = encodeURIComponent(t.dataset.id || "");
    switch (t.dataset.act || "open") {
      case "open":
        return this.app.workspace.openLinkText(t.dataset.open, "", false);
      case "approve":
        return call("/queue/" + id + "/approve", "Approve");
      case "reject":
        return call("/queue/" + id + "/reject", "Reject");
      case "undo":
        return call("/actions/" + id + "/undo", "Undo");
      case "accept":
        return call("/rules/" + id + "/accept", "Keep rule");
      case "dismiss":
        return call("/rules/" + id + "/dismiss", "Drop rule");
    }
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
    this.m = this.plugin.createMount(c, { fixedHeight: false });
    this.plugin.refresh(this.m);
  }
  async onClose() {
    if (this.m) this.plugin.destroyMount(this.m);
  }
}
