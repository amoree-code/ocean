// Ocean Home core: everything both faces share (Obsidian plugin, Companion app).
// The build prepends CSS, ORB and render.js; a face appends its shell (obsidian.js) or the
// browser bundle exports OceanCore. No host APIs are used here: the face passes `io`:
//   io.request(path, method, body) -> Promise<{ ok, status, json }>   (status 0 = unreachable)
//   io.save(data)                  -> Promise, persists { layout, templates, theme, cap, ... }
//   io.notify(text)                   short toast
//   io.openLink(target)               open a task or note path
//   io.isLight()                      true when the host is in a light theme ("auto" follows it)
//   io.local(now)                     optional: { tasks, projectCount, activity } from the vault
//   io.files                          optional: true adds the Files page (the owner's vault)
//   io.meetings                       optional: { status, record, stop } adds the Meetings page
//   io.openSettings()                 optional: the face has a settings panel (adds Settings to the side nav)
//   io.settingsTitle()                optional: tooltip for Settings, e.g. with its shortcut
// Rules: no token here; the face holds it. Dashboards read the local API; no logic in the UI.
const REFRESH_MS = 30000;
const SLOW_MS = 90000;

class OceanCore {
  constructor(io, data) {
    this.io = io;
    this.data = data || {};
    this.mounts = new Set();
    this.good = {};
    this.slow = {};
    this.slowAt = 0;
    this.slowBusy = false;
  }

  save() {
    return this.io.save(this.data);
  }

  async saveLayout(L) {
    this.data.layout = L;
    await this.save();
  }

  // ---- api ---------------------------------------------------------------
  async api(path, method = "GET", body) {
    let r;
    try {
      r = await this.io.request(path, method, body);
    } catch {
      r = { ok: false, status: 0, json: null };
    }
    // The API allows 120 reads a minute: when throttled or briefly down, keep showing the last good answer.
    if (method === "GET") {
      if (r.ok) this.good[path] = r;
      else if ((r.status === 429 || r.status === 0) && this.good[path])
        return this.good[path];
    }
    return r;
  }

  // ---- model -------------------------------------------------------------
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
    const [queue, actions, rules, pause, profiles, runs, schedule, day] =
      await Promise.all([
        this.api("/queue"),
        this.api("/actions"),
        this.api("/rules"),
        this.api("/pause"),
        this.api("/profiles"),
        this.api("/runs?limit=500"),
        this.api("/schedule"),
        this.api("/day"),
      ]);
    const costDay = this.slow.costDay || { ok: false };
    const costClient = this.slow.costClient || { ok: false };
    const local = this.io.local?.(now) || {};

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
      day: day.ok ? day.json : null,
      cap: this.data.cap ?? null,
      cost,
      tasks: local.tasks || [],
      projectCount: local.projectCount ?? 0,
      activity: local.activity ?? null,
    };
  }

  // ---- mounting: a shadow root that fills its host, no iframe, real pixel sizes ----
  createMount(host, { fixedHeight }) {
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
    shadow.addEventListener("input", (e) => vaultInput(this, m, e));
    shadow.addEventListener("keydown", (e) => vaultKey(this, m, e));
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
    if (this.data.shared?.["appearance.reduceMotion"] === true)
      m.host.setAttribute("data-motion", "reduce");
    else m.host.removeAttribute("data-motion");
    m.host.setAttribute(
      "data-theme",
      t === "auto" ? (this.io.isLight?.() ? "paper" : "dark") : t,
    );
  }
  applyThemeAll() {
    for (const m of this.mounts) this.applyTheme(m);
  }
  // After a shared setting changed from outside (the settings tab, the app): restyle and redraw.
  restyle() {
    for (const m of this.mounts) {
      this.applyTheme(m);
      m.last = "";
    }
    this.refreshAll();
  }
  async cycleTheme() {
    const order = ["auto", "dark", "paper", "contrast"];
    this.data.theme = order[(order.indexOf(this.themeOf()) + 1) % order.length];
    await this.save();
    for (const m of this.mounts) {
      this.applyTheme(m);
      m.last = "";
    }
    this.refreshAll();
  }
  // Each view keeps its own page; nothing is stored, so it opens on Home.
  async viewModel(m) {
    return {
      ...(await this.model()),
      page: m.page,
      profile: m.profile,
      theme: this.themeOf(),
      letterCase: this.data.letterCase === "upper" ? "upper" : "sentence",
      files: !!this.io.files,
      vault: m.vault,
      meetings: !!this.io.meetings,
      meet: m.meet,
      settings: typeof this.io.openSettings === "function",
      settingsTitle: this.io.settingsTitle?.() || "Settings",
    };
  }

  // Labels in capitals (the default) or in sentence case. User text is never changed.
  async cycleCase() {
    this.data.letterCase =
      this.data.letterCase === "upper" ? "sentence" : "upper";
    await this.save();
    for (const m of this.mounts) m.last = "";
    this.refreshAll();
  }

  // Edit mode keeps the layout it started from, so CANCEL can put it back.
  startEdit(m) {
    m.edit = {
      confirm: false,
      before: JSON.parse(JSON.stringify(normLayout(this.data.layout))),
    };
    m.last = "";
  }

  // Open the layout editor on the first visible mount.
  customize() {
    const m = [...this.mounts].find((x) => x.host.isConnected);
    if (m && !m.edit) {
      m.page = "home";
      this.startEdit(m);
      this.refresh(m);
    }
  }

  // Leaving Home keeps the layout changes, as DONE does. The new page starts at the top.
  openPage(m, page) {
    if (page === (m.page || "home")) return;
    m.page = page;
    m.edit = null;
    m.last = "";
    m.root.textContent = "";
    if (page === "files") vaultOpenPage(this, m);
    if (page === "meetings") meetOpenPage(this, m);
    return this.refresh(m);
  }

  openProfile(m, name) {
    m.profile = name;
    if (m.page !== "profiles") return this.openPage(m, "profiles");
    m.last = "";
    return this.refresh(m);
  }

  // Re-render only when the markup changed, and keep every panel's scroll position.
  paint(m, html, force = false) {
    if (html === m.last) return;
    // Never repaint under a drag or while something is being typed.
    const typing = /^(INPUT|TEXTAREA)$/.test(m.shadow.activeElement?.tagName);
    if (m.drag || (typing && !force)) return;
    const keep = {};
    m.root.querySelectorAll("[data-k]").forEach((e) => {
      keep[e.dataset.k] = [e.scrollTop, e.scrollLeft];
    });
    const cols = [...m.root.querySelectorAll(".main,.col")].map(
      (e) => e.scrollTop,
    );
    // A forced repaint (the vault's own) keeps the caret where it was.
    const at = typing ? m.shadow.activeElement : null;
    const caret = at && [at.selectionStart, at.selectionEnd, at.scrollTop];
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
    const next = at && m.root.querySelector(`.${at.classList[0]}`);
    if (next) {
      next.focus();
      next.setSelectionRange(caret[0], caret[1]);
      next.scrollTop = caret[2];
    }
  }

  async refresh(m) {
    if (!m.host.isConnected) return;
    const seq = ++m.seq;
    try {
      const html = renderHome(
        await this.viewModel(m),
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

  async paintNow(m, force) {
    if (!m.host.isConnected) return;
    try {
      this.paint(
        m,
        renderHome(
          await this.viewModel(m),
          this.data.layout,
          m.edit,
          this.data.templates,
        ),
        force,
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
    const nav = e.target.closest?.("[data-page]");
    if (nav) return this.openPage(m, nav.dataset.page);
    const vault = e.target.closest?.("[data-vault]");
    if (vault) return vaultAct(this, m, vault.dataset.vault, vault.dataset.arg);
    const meet = e.target.closest?.("[data-meet]");
    if (meet) return meetAct(this, m, meet.dataset.meet, meet.dataset.arg);
    const prof = !m.edit && e.target.closest?.("[data-prof]");
    if (prof) return this.openProfile(m, prof.dataset.prof);
    const lo = e.target.closest?.("[data-lo]");
    if (lo) {
      const op = lo.dataset.lo,
        id = lo.dataset.id;
      if (op === "theme") return this.cycleTheme();
      if (op === "case") return this.cycleCase();
      if (op === "settings") return this.io.openSettings?.();
      if (op === "edit") {
        this.startEdit(m);
        return this.refresh(m);
      }
      if (op === "cancel") {
        const before = m.edit?.before;
        m.edit = null;
        if (before) await this.saveLayout(before);
        for (const mm of this.mounts) mm.last = "";
        return this.refreshAll();
      }
      if (op === "done") {
        m.edit = null;
        m.last = "";
        return this.refresh(m);
      }
      if (op === "resetall" && !m.edit?.confirm) {
        m.edit = { ...m.edit, confirm: true };
        m.last = "";
        return this.refresh(m);
      }
      if (op === "tapply") {
        const k = id.slice(2),
          L = id.startsWith("b:")
            ? TEMPLATES.find((t) => t.id === k)?.layout
            : this.data.templates?.[k];
        if (!L) return;
        m.edit = { ...m.edit, confirm: false };
        await this.saveLayout(JSON.parse(JSON.stringify(normLayout(L))));
        for (const mm of this.mounts) mm.last = "";
        return this.refreshAll();
      }
      if (op === "tsave") {
        const name = (m.shadow.querySelector("input.tn")?.value || "")
          .trim()
          .slice(0, 24);
        if (!name) {
          this.io.notify("Type a name for the template first");
          return;
        }
        if (
          TEMPLATES.some((t) => t.name.toLowerCase() === name.toLowerCase())
        ) {
          this.io.notify("That name is used by a built-in template");
          return;
        }
        this.data.templates = {
          ...(this.data.templates || {}),
          [name]: JSON.parse(JSON.stringify(normLayout(this.data.layout))),
        };
        await this.save();
        this.io.notify("Saved template: " + name);
        for (const mm of this.mounts) mm.last = "";
        return this.refreshAll();
      }
      if (op === "tdel") {
        const t = { ...(this.data.templates || {}) };
        delete t[id.slice(2)];
        this.data.templates = t;
        await this.save();
        for (const mm of this.mounts) mm.last = "";
        return this.refreshAll();
      }
      if (op === "resetall") m.edit = { ...m.edit, confirm: false };
      const arg =
        op === "hm" || op === "hp"
          ? this.boxOf(m, id)?.getBoundingClientRect().height
          : undefined;
      return this.lay(op, id, arg);
    }
    if (m.edit) return;
    const t = e.target.closest?.("[data-act],[data-open]");
    if (!t) return;
    const op = t.dataset.act || "open";
    if (op === "open") return this.io.openLink(t.dataset.open);
    if (!OceanActions.OPS[op]) return;
    const r = await OceanActions.run(
      (path, method, body) => this.api(path, method, body),
      op,
      t.dataset.id || "",
    );
    const label = OceanActions.label(op);
    this.io.notify(
      r.ok ? `${label}: done` : `${label} failed (${r.error || "no API"})`,
    );
    this.refreshAll();
  }
}
