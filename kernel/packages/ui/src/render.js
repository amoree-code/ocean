// Ocean v3 Home renderer: pure function, model in, body markup out (English only).
// The Obsidian plugin renders it into a shadow root; the Companion app can reuse it as is.
// Globals injected by build.mjs: CSS (string), ORB (the Ocean icon, an svg string).
// Honesty: every panel tag comes from the model, LIVE only when its data really arrived.

const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );
const orb = (state = "idle") =>
  ORB.replace('data-state="idle"', `data-state="${state}"`);
const SYM = {
  active: "■",
  qa: "◧",
  todo: "□",
  wait: "❚❚",
  block: "▲",
  done: "✓",
  run: "▶",
};
const chip = (k, label) =>
  `<span class="chip ${k}"><b>${SYM[k]}</b>${label}</span>`;
const LIVE = `<span class="live">● LIVE</span>`;
const NOTWIRED = `<span class="samp">◌ NOT WIRED</span>`;
const PLANNED = `<span class="samp">◌ PLANNED</span>`;
const LOADING = `<span class="samp">◌ LOADING</span>`;
const sec = (n, title, tag, k = true, grab = "", hx = "") =>
  `<div class="sec${grab ? " grab" : ""}"${grab ? ` data-grab="${grab}"` : ""}>${grab ? `<u class="gp">⠿</u>` : ""}<b${k ? ' class="k"' : ""}>${n}</b><span class="mono">${title}</span><i></i>${tag ? `<span class="tag2 mono">${tag}</span>` : ""}${hx}</div>`;
// ---- customizable layout (pure data; the plugin stores it, the Companion app can reuse it) ----
// Columns: 0 left, 1 centre, 2 right. Centre panels are half (span 1) or full (span 2); two neighbouring halves share a row.
const PANELS = {
  needs: { name: "Needs you", col: 0 },
  runs: { name: "Running now", col: 0 },
  sched: { name: "Next in queue", col: 0 },
  kpi: { name: "At a glance", col: 1, span: 2 },
  done: { name: "Work done", col: 1, span: 1 },
  mix: { name: "Task mix", col: 1, span: 1 },
  spend: { name: "Spend this week", col: 1, span: 1 },
  busiest: { name: "Busiest profiles", col: 1, span: 1 },
  brief: { name: "Today", col: 1, span: 2, h: 240 },
  cost: { name: "Cost", col: 1, span: 1 },
  health: { name: "Health", col: 1, span: 1 },
  tasks: { name: "Tasks by status", col: 1, span: 2 },
  projects: { name: "Projects", col: 1, span: 1, h: 230 },
  activity: { name: "Activity", col: 1, span: 1, h: 230 },
  hero: { name: "Eye", col: 2 },
  voice: { name: "Voice mode", col: 2 },
  handled: { name: "Handled", col: 2 },
  rules: { name: "Rules inbox", col: 2 },
  profiles: { name: "Profiles", col: 2 },
};
const FIELDS = {
  kpi: [
    ["active", "Active"],
    ["qa", "In QA"],
    ["todo", "To do"],
    ["wait", "Waiting"],
    ["done", "Done"],
    ["proj", "Projects"],
  ],
  cost: [
    ["today", "Today + chart"],
    ["clients", "By client"],
    ["trio", "Week / avg / projection"],
    ["note", "Price note"],
  ],
  health: [
    ["svc", "Services"],
    ["doctor", "Doctor"],
    ["last", "Last check"],
  ],
  activity: [
    ["heat", "Heatmap"],
    ["stats", "Stats"],
  ],
  top: [
    ["svc", "Service"],
    ["profiles", "Profiles"],
    ["pause", "Pause"],
    ["today", "Today cost"],
  ],
};
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
function normLayout(raw) {
  const r = raw || {};
  const p = {};
  Object.keys(PANELS).forEach((id, i) => {
    const d = PANELS[id],
      o = (r.p && r.p[id]) || {};
    p[id] = {
      col: clamp(o.col ?? d.col, 0, 2),
      order: o.order ?? i,
      span: o.span ?? (d.span || 1),
      fr: o.fr ?? 1,
      h: o.h ?? (d.h || 0),
      hidden: !!o.hidden,
    };
  });
  const w = Array.isArray(r.colW) ? r.colW : [];
  return {
    colW: [clamp(w[0] ?? 300, 200, 560), clamp(w[1] ?? 260, 200, 560)],
    p,
    f: r.f || {},
  };
}
// Visible panels per column; in the centre column two neighbouring halves form one row.
function columnsOf(L) {
  const cols = [[], [], []];
  Object.keys(L.p)
    .filter((id) => !L.p[id].hidden)
    .sort((a, b) => L.p[a].order - L.p[b].order)
    .forEach((id) => {
      cols[L.p[id].col].push(id);
    });
  return cols.map((ids, c) => {
    if (c !== 1) return ids.map((id) => [id]);
    const out = [];
    for (let i = 0; i < ids.length; ) {
      if (
        L.p[ids[i]].span === 1 &&
        i + 1 < ids.length &&
        L.p[ids[i + 1]].span === 1
      ) {
        out.push([ids[i], ids[i + 1]]);
        i += 2;
      } else {
        out.push([ids[i]]);
        i++;
      }
    }
    return out;
  });
}
// One edit: returns the new stored layout. `arg` is a measured size from the UI where needed.
function layoutOp(raw, op, id, arg) {
  if (op === "resetall") return {};
  const L = normLayout(raw);
  const q = L.p[id] || {};
  const maxOrder = () =>
    Math.max(0, ...Object.values(L.p).map((x) => x.order)) + 1;
  const group = () => {
    for (const col of columnsOf(L))
      for (const g of col) if (g.includes(id)) return g;
    return [id];
  };
  const setH = (h) =>
    group().forEach((i) => {
      L.p[i].h = h;
    });
  switch (op) {
    case "left":
    case "right": {
      const c = clamp(q.col + (op === "left" ? -1 : 1), 0, 2);
      if (c !== q.col) {
        q.col = c;
        q.order = maxOrder();
      }
      break;
    }
    case "up":
    case "down": {
      const l = columnsOf(L)[q.col].flat(),
        i = l.indexOf(id),
        j = i + (op === "up" ? -1 : 1);
      if (j >= 0 && j < l.length) {
        const o = L.p[l[j]],
          t = o.order;
        o.order = q.order;
        q.order = t;
      }
      break;
    }
    case "span":
      q.span = q.span === 2 ? 1 : 2;
      break;
    case "wm":
      q.fr = clamp(+(q.fr - 0.25).toFixed(2), 0.5, 2);
      break;
    case "wp":
      q.fr = clamp(+(q.fr + 0.25).toFixed(2), 0.5, 2);
      break;
    case "hm":
      setH(Math.max(90, Math.round((arg || q.h || 200) - 40)));
      break;
    case "hp":
      setH(Math.round((arg || q.h || 200) + 40));
      break;
    case "seth":
      setH(Math.max(90, Math.round(arg)));
      break;
    case "hauto":
      setH(0);
      break;
    case "hide":
      q.hidden = true;
      break;
    case "show":
      q.hidden = false;
      q.order = maxOrder();
      break;
    case "moveto": {
      const ids = Object.keys(L.p)
        .sort((a, b) => L.p[a].order - L.p[b].order)
        .filter((i) => i !== id);
      let at = arg.before && arg.before !== id ? ids.indexOf(arg.before) : -1;
      if (at < 0) at = ids.length;
      ids.splice(at, 0, id);
      ids.forEach((i, k) => {
        L.p[i].order = k;
      });
      q.col = clamp(arg.col, 0, 2);
      break;
    }
    case "setspan":
      q.span = arg === 2 ? 2 : 1;
      break;
    case "setfr":
      group().forEach((i, k) => {
        L.p[i].fr = clamp(+arg[k].toFixed(2), 0.5, 1.5);
      });
      break;
    case "colw":
      L.colW = [
        clamp(Math.round(arg[0]), 200, 560),
        clamp(Math.round(arg[1]), 200, 560),
      ];
      break;
    case "field": {
      const [pn, fl] = id.split(".");
      L.f[pn] = { ...(L.f[pn] || {}), [fl]: L.f[pn]?.[fl] === false };
      break;
    }
  }
  return L;
}
// ---- templates: a layout is plain data, so a template is just a named layout ----
function fromSpec(sp) {
  const L = normLayout(null);
  (sp.hide || []).forEach((i) => {
    L.p[i].hidden = true;
  });
  Object.entries(sp.col || {}).forEach(([i, v]) => {
    L.p[i].col = v;
  });
  Object.entries(sp.span || {}).forEach(([i, v]) => {
    L.p[i].span = v;
  });
  Object.entries(sp.h || {}).forEach(([i, v]) => {
    L.p[i].h = v;
  });
  (sp.order || []).forEach((i, k) => {
    L.p[i].order = k - 50;
  });
  if (sp.colW) L.colW = sp.colW;
  return L;
}
const TEMPLATES = [
  {
    id: "default",
    name: "Default",
    note: "Everything, as designed",
    layout: normLayout(null),
  },
  {
    id: "focus",
    name: "Focus",
    note: "Approvals, numbers and tasks",
    layout: fromSpec({
      hide: [
        "sched",
        "voice",
        "handled",
        "profiles",
        "activity",
        "projects",
        "done",
        "mix",
        "spend",
        "busiest",
      ],
      span: { kpi: 2, tasks: 2 },
      h: { tasks: 380 },
      order: ["kpi", "tasks", "health", "cost"],
      colW: [320, 240],
    }),
  },
  {
    id: "operator",
    name: "Operator",
    note: "Queue, runs and actions side by side",
    layout: fromSpec({
      hide: [
        "voice",
        "profiles",
        "cost",
        "projects",
        "activity",
        "brief",
        "done",
        "mix",
        "spend",
        "busiest",
      ],
      col: { handled: 0, rules: 0 },
      span: { kpi: 2, tasks: 2 },
      colW: [380, 260],
    }),
  },
  {
    id: "analyst",
    name: "Analyst",
    note: "Cost, health, projects, activity",
    layout: fromSpec({
      hide: ["runs", "sched", "voice", "brief"],
      span: { kpi: 2, tasks: 2 },
      h: { projects: 320, activity: 320 },
      order: ["kpi", "cost", "health", "projects", "activity", "tasks"],
      colW: [260, 300],
    }),
  },
  {
    id: "minimal",
    name: "Minimal",
    note: "Needs you, numbers, tasks",
    layout: fromSpec({
      hide: [
        "brief",
        "runs",
        "sched",
        "cost",
        "health",
        "projects",
        "activity",
        "voice",
        "handled",
        "rules",
        "profiles",
        "done",
        "mix",
        "spend",
        "busiest",
      ],
      span: { kpi: 2, tasks: 2 },
      colW: [300, 240],
    }),
  },
];
// Tiny wireframe of a layout, drawn from the same data the real view uses.
function thumb(raw) {
  const L = normLayout(raw),
    cols = columnsOf(L),
    W = 76,
    H = 46,
    g = 2;
  const tw = L.colW[0] + 560 + L.colW[1],
    cw = [L.colW[0], 560, L.colW[1]].map((v) => (v / tw) * (W - 2 * g));
  let x = 0,
    out = "";
  cols.forEach((groups, c) => {
    const wt = groups.map((gr) =>
      Math.max(...gr.map((i) => L.p[i].h)) > 0
        ? Math.max(...gr.map((i) => L.p[i].h)) / 200
        : 1,
    );
    const sum = wt.reduce((a, b) => a + b, 0) || 1,
      avail = H - Math.max(0, groups.length - 1) * g;
    let y = 0;
    groups.forEach((gr, gi) => {
      const hh = (wt[gi] / sum) * avail,
        fs = gr.map((i) => L.p[i].fr),
        ft = fs.reduce((a, b) => a + b, 0);
      let xx = x;
      gr.forEach((id, k) => {
        const ww = ((cw[c] - (gr.length - 1) * g) * fs[k]) / ft;
        out += `<rect x="${xx.toFixed(1)}" y="${y.toFixed(1)}" width="${ww.toFixed(1)}" height="${hh.toFixed(1)}" class="${id === "needs" ? "r" : ""}"/>`;
        xx += ww + g;
      });
      y += hh + g;
    });
    x += cw[c] + g;
  });
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${out}</svg>`;
}
const empty = (text) =>
  `<div class="h"><span class="dim grow">${text}</span></div>`;
const seg = (n, total = 20) =>
  `<span class="seg">${Array.from({ length: total }, (_, i) => `<i${i < n ? ' class="f"' : ""}></i>`).join("")}</span>`;
const money = (n) => `$${(n ?? 0).toFixed(2)}`;
const ago = (iso, now) => {
  const t = Date.parse(iso);
  if (!t) return "";
  const m = Math.max(0, Math.round((now - t) / 60000));
  return m < 1
    ? "now"
    : m < 60
      ? `${m}m`
      : m < 1440
        ? `${Math.round(m / 60)}h`
        : `${Math.round(m / 1440)}d`;
};
// Words that stay in capitals in sentence case.
const KEEP_CAPS = new Set([
  "QA",
  "API",
  "AA",
  "AI",
  "ID",
  "UI",
  "OK",
  "PR",
  "MCP",
  "SSE",
  "URL",
  "CPU",
  "V3",
]);
const PROPER = new Set([
  "OCEAN",
  "OBSIDIAN",
  "MON",
  "TUE",
  "WED",
  "THU",
  "FRI",
  "SAT",
  "SUN",
  "JAN",
  "FEB",
  "MAR",
  "APR",
  "MAY",
  "JUN",
  "JUL",
  "AUG",
  "SEP",
  "OCT",
  "NOV",
  "DEC",
]);
// "SERVICE DOWN · PROFILES 0" -> "Service down · Profiles 0". Only text with no lower-case letter
// is touched, so task titles and other user text keep their own case.
function sentence(text) {
  if (/[a-z]/.test(text) || !/[A-Z].*[A-Z]/.test(text)) return text;
  let start = true;
  return text.replace(/[A-Z][A-Z0-9]*|[·/=:—()]|[^A-Z·/=:—()]+/g, (t) => {
    if (/^[·/=:—(]$/.test(t)) {
      start = true;
      return t;
    }
    if (!/^[A-Z]/.test(t)) {
      if (/[0-9]/.test(t)) start = false;
      return t;
    }
    const out = KEEP_CAPS.has(t)
      ? t
      : start || PROPER.has(t)
        ? t[0] + t.slice(1).toLowerCase()
        : t.toLowerCase();
    start = false;
    return out;
  });
}
const sentenceHtml = (html) =>
  html.replace(/>([^<]+)</g, (all, text) => `>${sentence(text)}<`);

// ---- pages: Home is the customizable dashboard, the others are fixed views of its panels ----
// A page is listed only when it has a real source.
// `face` names what the face must offer: Obsidian has its own editor, so Files is the app's, and
// only the app can record, so Meetings is too.
const PAGES = {
  home: {
    label: "Home",
    icon: '<path d="M2.5 7 8 2.5 13.5 7v6.5h-4V9.5h-3v4h-4z"/>',
  },
  day: {
    label: "My day",
    sub: "Today's plan and what runs next.",
    icon: '<rect x="2.5" y="3.5" width="11" height="10" rx="2"/><path d="M2.5 7h11M5.5 2v3M10.5 2v3"/>',
    cols: [["brief"], ["sched"]],
  },
  approvals: {
    label: "Approvals",
    sub: "Only risky actions wait for you.",
    icon: '<path d="m3 8.5 3.2 3.2L13 4.8"/>',
    cols: [["needs"], ["handled"]],
  },
  work: {
    label: "Work",
    sub: "What Ocean is doing and what comes next.",
    icon: '<path d="M3 4.5h10M3 8h10M3 11.5h6"/>',
    cols: [["runs", "sched"], ["tasks"]],
  },
  profiles: {
    label: "Profiles",
    sub: "The ways Ocean can work for you.",
    icon: '<circle cx="8" cy="5.5" r="2.7"/><path d="M3 13.5c.6-2.6 2.6-3.9 5-3.9s4.4 1.3 5 3.9"/>',
    cols: [["profiles"], ["profile"]],
  },
  files: {
    label: "Files",
    sub: "Your vault: open, edit and create notes.",
    face: "files",
    icon: '<path d="M2 4.5a1 1 0 0 1 1-1h3.2l1.5 1.5H13a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/>',
    cols: [],
  },
  meetings: {
    label: "Meetings",
    sub: "Record, then read what was said.",
    face: "meetings",
    icon: '<path d="M2 8c1.5 0 1.5-4 3-4s1.5 8 3 8 1.5-8 3-8 1.5 4 3 4"/>',
    cols: [],
  },
  memory: {
    label: "Memory",
    sub: "Rules waiting for your review.",
    icon: '<path d="M8 2.5 14 5.5 8 8.5 2 5.5zM2 8.5l6 3 6-3M2 11l6 3 6-3"/>',
    cols: [["rules"]],
  },
  // The app's own pages (T-355): Obsidian has its own settings for these.
  links: {
    label: "Connections",
    face: "app",
    icon: '<path d="M7 9a2.5 2.5 0 0 0 3.5 0l2-2A2.5 2.5 0 0 0 9 3.5l-.7.7M9 7a2.5 2.5 0 0 0-3.5 0l-2 2A2.5 2.5 0 0 0 7 12.5l.7-.7"/>',
    cols: [],
  },
  skills: {
    label: "Skills",
    face: "app",
    icon: '<path d="M3 3h4a1 1 0 0 1 1 1v9a1 1 0 0 0-1-1H3zM13 3H9a1 1 0 0 0-1 1v9a1 1 0 0 1 1-1h4z"/>',
    cols: [],
  },
  tools: {
    label: "Tools",
    face: "app",
    icon: '<path d="M6 1.5v3M10 1.5v3M4 4.5h8V7a4 4 0 0 1-8 0zM8 11v3.5"/>',
    cols: [],
  },
};
const icon = (paths) =>
  `<svg class="ic" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
const greeting = (now) => {
  const h = new Date(now).getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
};

// The line under the greeting.
function homeLine(m) {
  const need = m.queue?.items ?? [];
  if (!m.queue) return "The approval queue is not reachable.";
  if (!need.length) return "Nothing is waiting for you.";
  return need.length === 1
    ? "One thing needs you."
    : `${need.length} things need you.`;
}

function renderHome(m, rawLayout, edit, userTpls) {
  let html = renderUpper(m, rawLayout, edit, userTpls);
  if (m.letterCase === "sentence") html = sentenceHtml(html);
  // A host without an ask window hides the buttons that only open one.
  if (m.app?.ask === false)
    html = html.replace('class="shell"', 'class="shell noask"');
  // The vault goes in last: its names and text are the owner's and never change case.
  return html
    .replace(TIDE_SLOT, () =>
      m.app?.ask === false
        ? renderObsidianHome(m, homeLine(m))
        : renderTide(m, homeLine(m)),
    )
    .replace(PAGE_SLOT, () => renderAppPage(m, m.page))
    .replace(VAULT_SLOT, () => renderVault(m.vault || {}))
    .replace(MEETINGS_SLOT, () => renderMeetings(m.meet || {}));
}

// The app's side bar: grouped, the same on every page, folded only when the owner folds it.
const NAV_GROUPS = [
  ["", ["home", "day", "approvals"]],
  ["Work", ["work", "files", "meetings", "memory"]],
  ["Set up", ["profiles", "links", "skills", "tools"]],
];
const SETTINGS_ICONS = {
  general:
    '<path d="M2 4.5h12M2 11.5h12"/><circle cx="6" cy="4.5" r="1.7"/><circle cx="10" cy="11.5" r="1.7"/>',
  appearance:
    '<circle cx="8" cy="8" r="6"/><path d="M8 2v12M8 5h4M8 8h6M8 11h4"/>',
  presence:
    '<rect x="2" y="3" width="12" height="8.500" rx="1.500"/><path d="M5.500 14h5"/>',
  approvals: '<path d="M4 11V7a4 4 0 0 1 8 0v4l1 1.500H3zM6.500 14.500h3"/>',
  voice:
    '<rect x="6" y="1.500" width="4" height="8" rx="2"/><path d="M3.500 7.500a4.500 4.500 0 0 0 9 0M8 12v2.500"/>',
  shortcuts:
    '<rect x="1.500" y="4" width="13" height="8" rx="1.500"/><path d="M4 7h0M7 7h0M10 7h0M12 7h0M5 9.500h6"/>',
  ai: '<path d="m8 1.500 1.700 4.800L14.500 8l-4.800 1.700L8 14.500 6.300 9.700 1.500 8l4.800-1.700z"/>',
};
function appNav(m, { brand, pageItem, offered, navItem, settings }) {
  const folded = Boolean(m.rail);
  const groups = NAV_GROUPS.map(([title, ids]) => {
    const items = ids.filter(offered).map(pageItem).join("");
    // Settings opens into its own pages, right under its entry.
    const pages = (m.settingsOpen ? m.settingsPages || [] : [])
      .map((p) =>
        navItem(
          `data-settings="${p.id}" title="${esc(p.label)}"${p.current ? ' aria-current="page"' : ""}`,
          SETTINGS_ICONS[p.id] || "",
          esc(p.label),
        ).replace('class="ni"', 'class="ni nsub"'),
      )
      .join("");
    const extra = title === "Set up" ? settings + pages : "";
    return `${title ? `<span class="ngroup"><span class="nl">${title}</span></span>` : ""}${items}${extra}`;
  }).join("");
  const label = folded ? "Show names" : "Hide names";
  const fold = navItem(
    `data-lo="rail" title="${label}" aria-pressed="${folded}"`,
    folded
      ? '<path d="m6 3.5 4.5 4.5L6 12.5"/>'
      : '<path d="M10 3.5 5.500 8l4.5 4.5"/>',
    label,
  ).replace('class="ni"', 'class="ni nfold"');
  const current = profileOrder(m).current;
  const who = current
    ? `<button type="button" class="who-card" data-page="profiles" title="Profile: ${esc(profileTitle(current))}">${profileIcon(current)}<span class="nl"><b>${esc(profileTitle(current))}</b><small>Switch profile</small></span></button>`
    : "";
  return `<nav class="nav app${folded ? " rail" : ""}" aria-label="Ocean">${brand}${groups}<span class="ngap"></span>${fold}${who}</nav>`;
}

// A run still marked running a day after its last word has stopped without saying so.
function runStuck(r, now) {
  return now - Date.parse(r.updatedAt) >= 864e5;
}
// A run without a name is called by what started it, not by its whole id.
function runName(r) {
  return (
    r.label ||
    r.workflowId ||
    `${r.source || "run"} · ${String(r.runId).slice(0, 8)}`
  );
}

function renderUpper(m, rawLayout, edit, userTpls) {
  const L = normLayout(rawLayout);
  const offered = (id) => !PAGES[id].face || !!m[PAGES[id].face];
  const page = PAGES[m.page] && offered(m.page) ? m.page : "home";
  const home = page === "home";
  const ed = home && !!edit;
  const F = (p, f) => L.f?.[p]?.[f] !== false;
  // A field is a clickable ghost in edit mode (shown dimmed when off), absent when off otherwise.
  const on = (p, f) => ed || F(p, f);
  const fa = (p, f, cls = "") => {
    const c = [cls, ed ? "fld" : "", ed && !F(p, f) ? "off" : ""]
      .filter(Boolean)
      .join(" ");
    return (
      (ed
        ? ` data-lo="field" data-id="${p}.${f}" title="Click to show or hide"`
        : "") + (c ? ` class="${c}"` : "")
    );
  };
  const now = m.now;
  const t = m.tasks || [];
  const n = (...s) => t.filter((x) => s.includes(x.state)).length;
  const need = m.queue?.items ?? [];
  const live = (ok) => (ok ? LIVE : NOTWIRED);
  const dateStr = new Date(now)
    .toLocaleDateString("en-GB", {
      weekday: "short",
      day: "2-digit",
      month: "short",
      year: "numeric",
    })
    .replace(/,/g, "")
    .toUpperCase();

  // 01 needs you
  const needs = need.length
    ? need
        .map((q) => {
          const a = q.action || {};
          const tags = OceanRisk.signals(q).map((x) => [x.label, x.bad]);
          return `<div class="qcard"><div class="qh"><span class="mono red">▲ NEEDS YOU</span><span class="mono dim">${esc((a.profile || "").toUpperCase())} · ${ago(q.queuedAt, now)}</span></div>
<div class="qt">${esc(a.op)} → ${esc(a.target)}</div>
<div class="why">${tags.map((w) => `<span class="tag ${w[1] ? "r" : ""}">${w[1] ? "✗" : "✓"} ${w[0]}</span>`).join("")}</div>
<div class="acts"><span class="btn r" data-act="approve" data-id="${esc(q.actionId)}">APPROVE</span><span class="btn" data-act="reject" data-id="${esc(q.actionId)}">REJECT</span></div></div>`;
        })
        .join("")
    : !m.queue
      ? empty("APPROVAL QUEUE IS NOT REACHABLE")
      : `<div class="qcard calm"><div class="ck">✓</div><div class="mono" style="color:var(--color-status-ok)">ALL CLEAR</div><div class="qt dim">Nothing is waiting for your approval.</div></div>`;

  // 02 running now
  const runs = m.runs?.runs;
  const RK = (s) =>
    /wait|approv|pend|queue/.test(s)
      ? "wait"
      : /fail|error|cancel/.test(s)
        ? "block"
        : /done|succe|complet/.test(s)
          ? "done"
          : "run";
  const openRuns = (runs || []).filter((r) =>
    ["run", "wait"].includes(RK(r.state)),
  );
  const liveRuns = openRuns.filter((r) => !runStuck(r, now));
  const stuckRuns = openRuns.length - liveRuns.length;
  const lastDone = (runs || []).find((r) => RK(r.state) === "done");
  const runRows = openRuns.length
    ? openRuns
        .map((r) => {
          const stuck = runStuck(r, now);
          const k = stuck ? "wait" : RK(r.state);
          const el = Math.max(
            0,
            Math.round((now - Date.parse(r.startedAt)) / 1000),
          );
          const mm = String(Math.floor(el / 60)).padStart(2, "0"),
            ss = String(el % 60).padStart(2, "0");
          return `<div class="rn ${k}"><div class="r1">${orb()}<b class="rt">${esc(runName(r))}</b>${chip(k, stuck ? "STUCK" : k === "run" ? "RUNNING" : "WAITING")}<span class="m mono dim">${stuck ? `silent ${ago(r.updatedAt, now)}` : `${mm}:${ss}`} · ${money(r.costUsd)}</span></div>
<div class="r2 mono dim"><span>${esc((r.profile || "").toUpperCase())}</span><span>${esc(r.reason || r.source || "")}</span></div></div>`;
        })
        .join("")
    : empty(runs ? "No run in progress" : "Run ledger is not reachable");
  const lastRow = lastDone
    ? `<div class="h"><span class="dim">LAST DONE</span><span>${esc(runName(lastDone))}</span><span class="dim">${ago(lastDone.updatedAt, now)} · ${money(lastDone.costUsd)}</span></div>`
    : "";

  // 03 next in queue
  const sched = m.schedule;
  const inTime = (iso) => {
    const d = Date.parse(iso) - now;
    if (!Number.isFinite(d)) return "";
    const a = Math.abs(d),
      mins = Math.round(a / 60000);
    const t =
      mins < 1
        ? "now"
        : mins < 60
          ? `${mins}m`
          : mins < 1440
            ? `${Math.round(mins / 60)}h`
            : `${Math.round(mins / 1440)}d`;
    return d < 0
      ? mins < 1
        ? "DUE NOW"
        : `DUE ${t} AGO`
      : `IN ${t.toUpperCase()}`;
  };
  const every = (ms) =>
    ms % 864e5 === 0
      ? `${ms / 864e5}d`
      : ms % 36e5 === 0
        ? `${ms / 36e5}h`
        : `${Math.max(1, Math.round(ms / 6e4))}m`;
  const schedRows = sched?.length
    ? sched
        .map(
          (s) =>
            `<div class="h"><span class="dim">${s.enabled ? inTime(s.nextRunAt) : "OFF"}</span><span>${esc(s.id)}</span><span class="dim">${esc(s.profile || "")} · every ${every(s.intervalMs)}${s.stoppedReason ? " · STOPPED" : ""}</span></div>`,
        )
        .join("")
    : empty(sched ? "Nothing scheduled" : "Schedule is not reachable");

  // 04 at a glance
  const doneRecent = t.filter(
    (x) => x.state === "done" && x.updatedMs >= now - 14 * 864e5,
  ).length;
  const KT = [
    ["active", "ACTIVE", n("active"), ""],
    ["qa", "IN QA", n("in-qa"), ""],
    ["todo", "TO DO", n("todo"), ""],
    ["wait", "WAITING", n("paused", "blocked"), ""],
    ["done", "DONE", n("done"), `14D · ${doneRecent}`],
    ["proj", "PROJECTS", m.projectCount ?? 0, ""],
  ];
  const kpiTiles = ed ? KT : KT.filter((x) => F("kpi", x[0]));
  const kpi = kpiTiles
    .map(
      ([k, e, v, sub]) =>
        `<div${fa("kpi", k)}><span class="mono dim">${e}</span><div class="kb"><span class="big">${v}</span><span class="dl mono dim">${sub}</span></div></div>`,
    )
    .join("");

  // 05 cost
  const c = m.cost;
  const days = (c?.days || []).map((d) => d.cost);
  const dmax = Math.max(...days, 0.01);
  const cap = m.cap ?? null;
  const costBars = days.length
    ? `<svg viewBox="0 0 ${days.length * 16} 54" class="cb" preserveAspectRatio="none">${days
        .map((d, i) => {
          const h = (d / dmax) * 44;
          const last = i === days.length - 1;
          return `<rect x="${i * 16 + 2}" y="${52 - h}" width="11" height="${h}" rx="3" fill="var(--color-accent)" opacity="${last ? 1 : 0.4}"/>`;
        })
        .join("")}</svg>`
    : "";
  const clients = c?.byClient || [];
  const cmax = Math.max(...clients.map((x) => x.cost), 0.01);
  const clientRows = clients
    .map(
      (x) =>
        `<div class="pr">${orb()}<span class="mono">${esc(x.key)}</span><span class="pbar"><i style="width:${Math.round((x.cost / cmax) * 100)}%"></i></span><span class="mono">${money(x.cost)}</span></div>`,
    )
    .join("");
  const week = days.slice(-7).reduce((a, b) => a + b, 0);
  const avg = days.length ? days.reduce((a, b) => a + b, 0) / days.length : 0;
  const today = days.length ? days[days.length - 1] : 0;
  const showToday = on("cost", "today"),
    showCl = on("cost", "clients");
  const costBody = c
    ? `${showToday || showCl ? `<div class="cost${showToday && showCl ? "" : " one"}">${showToday ? `<div${fa("cost", "today")}><span class="mono dim">TODAY</span><div class="cbig">${money(today)} <small>${cap ? `/ $${cap} CAP` : "NO CAP SET"}</small></div>${cap ? `<div style="margin-top:8px">${seg(Math.min(20, Math.round((today / cap) * 20)))}</div>` : ""}<div class="mono dim" style="margin-top:6px">LAST 14 DAYS</div>${costBars}</div>` : ""}${showCl ? `<div${fa("cost", "clients")}><span class="mono dim">BY CLIENT · 7 DAYS</span><div style="margin-top:6px">${clientRows || '<span class="mono dim">none</span>'}</div><div class="mono dim" style="margin-top:14px">REQUESTS · 14 DAYS</div><div class="mono" style="margin-top:4px">${(c.requests ?? 0).toLocaleString()}</div></div>` : ""}</div>` : ""}
${on("cost", "trio") ? `<div${fa("cost", "trio", "trio")}><div><span class="mono dim">THIS WEEK</span><b>${money(week)}</b></div><div><span class="mono dim">AVG / DAY</span><b>${money(avg)}</b></div><div><span class="mono dim">30-DAY PROJECTION</span><b>${money(avg * 30)}</b></div></div>` : ""}
${on("cost", "note") ? `<div${fa("cost", "note", "guard mono")}><b>✓</b><span>Priced as of ${esc(c.pricesAsOf || "?")}</span></div>` : ""}`
    : empty(m.costPending ? "Loading cost report…" : "Cost report unavailable");

  // 06 health
  const h = m.health;
  const svc = m.status?.service;
  const sv = [
    [
      svc?.running ? "ok" : "warn",
      "SERVICE",
      svc?.pid ? `pid ${svc.pid}` : "",
      svc?.running ? "✓ OK" : "▲ DOWN",
    ],
    [
      m.apiMs != null ? "ok" : "warn",
      "LOCAL API",
      m.apiMs != null ? `${m.apiMs} ms` : "—",
      m.apiMs != null ? "✓ OK" : "▲ DOWN",
    ],
    [
      m.pause?.paused ? "warn" : "ok",
      "PAUSE",
      m.pause?.paused ? esc(m.pause.reason || "") : "",
      m.pause?.paused ? "▲ PAUSED" : "✓ OFF",
    ],
    [m.runs ? "ok" : "dim", "RUN LEDGER", "", m.runs ? "✓ OK" : "◌ OFFLINE"],
  ]
    .map(
      ([k, name, lat, st]) =>
        `<div class="sv ${k}"><span class="mono">${name}</span><span class="mono dim">${lat}</span><span class="mono st">${st}</span></div>`,
    )
    .join("");
  const counts = h?.report?.counts;
  const first = h?.report?.findings?.[0];
  const healthBody = `${ed ? `<div${fa("health", "svc")}>${sv}</div>` : F("health", "svc") ? sv : ""}
${
  on("health", "doctor")
    ? `<div${fa("health", "doctor", "hh")}><div><span class="mono dim">DOCTOR</span><b><span style="color:${counts?.fail ? "var(--color-signal-red)" : "var(--color-status-ok)"}">${counts?.fail ?? "–"}</span> / <span style="color:var(--color-status-warn)">${counts?.warn ?? "–"}</span> / ${counts?.info ?? "–"}</b><span class="mono dim">FAIL / WARN / INFO</span></div>
<div><span class="mono dim">STATUS</span><b>${esc((h?.report?.status || (m.healthPending ? "checking" : "—")).toUpperCase())}</b></div>
<div><span class="mono dim">TOP FINDING</span><div class="mono finding">${esc(first?.message || (m.healthPending ? "doctor is running" : "none"))}</div></div></div>`
    : ""
}
${on("health", "last") ? `<div${fa("health", "last", "guard mono")}><span class="dim">LAST CHECK ${h ? ago(h.report.generatedAt, now).toUpperCase() + " AGO" : "—"}</span></div>` : ""}`;

  // 07 tasks by status (every task, scrolls inside the panel)
  const RANK = {
    active: 0,
    "in-qa": 1,
    todo: 2,
    blocked: 3,
    paused: 4,
    done: 5,
  };
  const CHIP = {
    active: ["active", "ACTIVE"],
    "in-qa": ["qa", "IN QA"],
    todo: ["todo", "TO DO"],
    blocked: ["block", "BLOCKED"],
    paused: ["wait", "PAUSED"],
    done: ["done", "DONE"],
  };
  const sortedTasks = [...t]
    .filter((x) => CHIP[x.state])
    .sort((a, b) => RANK[a.state] - RANK[b.state] || b.updatedMs - a.updatedMs);
  const taskRows =
    sortedTasks
      .map((x) => {
        const [k, name] = CHIP[x.state];
        const d = Math.floor((now - x.updatedMs) / 864e5);
        return `<div class="lrow ${k}" data-open="${esc(x.path)}"><span class="c">${chip(k, name)}</span><span class="id">${esc(x.id)}</span><span class="t" title="${esc(x.title)}">${esc(x.title)}</span><span class="p">${esc(x.project)}</span><span class="u">${d <= 0 ? "today" : d + "d"}</span></div>`;
      })
      .join("") || empty("No tasks found in the vault");

  // 08 projects (all of them)
  const byProject = {};
  for (const x of t) {
    byProject[x.project] ??= {
      a: 0,
      q: 0,
      t: 0,
      w: 0,
      d: 0,
      all: 0,
    };
    const p = byProject[x.project];
    p.all++;
    if (x.state === "active") p.a++;
    else if (x.state === "in-qa") p.q++;
    else if (x.state === "todo") p.t++;
    else if (x.state === "paused" || x.state === "blocked") p.w++;
    else if (x.state === "done") p.d++;
  }
  const projRows = Object.entries(byProject)
    .sort(
      (a, b) =>
        b[1].a +
          b[1].q +
          b[1].t +
          b[1].w -
          (a[1].a + a[1].q + a[1].t + a[1].w) || b[1].all - a[1].all,
    )
    .map(
      ([name, p]) =>
        `<tr><td title="${esc(name)}">${esc(name || "—")}</td><td class="n">${p.a || "–"}</td><td class="n">${p.q || "–"}</td><td class="n">${p.t || "–"}</td><td class="n">${p.w || "–"}</td><td><span class="bar"><i style="width:${Math.round((p.d / p.all) * 100)}%"></i></span>${p.d} / ${p.all}</td></tr>`,
    )
    .join("");
  const projTable = `<table><thead><tr><th>PROJECT</th><th class="n">ACT</th><th class="n">QA</th><th class="n">TODO</th><th class="n">WAIT</th><th>DONE / ALL</th></tr></thead><tbody>${projRows}</tbody></table>`;

  // 09 activity
  const act = m.activity || {
    levels: [],
    total: 0,
    streak: 0,
    best: 0,
    today: 0,
  };
  const heat = act.levels.map((l) => `<i data-l="${l}"></i>`).join("");
  const doneWeek = t.filter(
    (x) => x.state === "done" && x.updatedMs >= now - 7 * 864e5,
  ).length;
  const actBody = `${on("activity", "heat") ? `<div${fa("activity", "heat", "heat")}>${heat}</div>` : ""}${
    on("activity", "stats")
      ? `<div${fa("activity", "stats", "hs")}>${[
          ["STREAK", act.streak + " d"],
          ["BEST DAY", act.best + " notes"],
          ["TODAY", act.today + " notes"],
          ["DONE / WEEK", doneWeek + " tasks"],
        ]
          .map(
            ([e, v]) =>
              `<div><span class="mono dim">${e}</span><b>${v}</b></div>`,
          )
          .join("")}</div>`
      : ""
  }`;

  // side panel
  const handled = m.actions?.items;
  const handledRows = handled?.length
    ? handled
        .map((a) => {
          const txt = (
            (a.action?.op || "") +
            " " +
            (a.action?.target || "")
          ).trim();
          return `<div class="h"><span title="${esc(txt)}">${esc(txt)}</span>${a.undo?.state === "available" ? `<span class="btn" data-act="undo" data-id="${esc(a.actionId)}">UNDO</span>` : `<span class="dim">${a.failed ? "FAILED" : "DONE"}</span>`}</div>`;
        })
        .join("")
    : empty("Nothing handled yet today");
  // The morning plan and the day's account, as `ocean rhythm` wrote them (T-352).
  const dayLine = (text, cls = "") =>
    `<div class="h"><span class="grow ${cls}" dir="auto" title="${esc(text)}">${esc(text)}</span></div>`;
  const dayHead = (text) =>
    `<div class="h"><span class="mono dim grow">${esc(text)}</span></div>`;
  const brief = m.day;
  const morningRows = (brief?.morning ?? [])
    .map(
      (sec) =>
        dayHead(
          `${sec.title.toUpperCase()}${sec.total > sec.items.length ? ` · ${sec.items.length} OF ${sec.total}` : ""}`,
        ) + sec.items.map((item) => dayLine(item)).join(""),
    )
    .join("");
  const eveningRows = brief?.evening
    ? dayHead(
        brief.evening.date === brief.date
          ? "THIS EVENING"
          : "YESTERDAY EVENING",
      ) +
      dayLine(brief.evening.summary) +
      brief.evening.journal.map((item) => dayLine(item, "dim")).join("")
    : "";
  const briefRows =
    morningRows + eveningRows ||
    empty(brief ? "Nothing written for today yet" : "Not connected");
  const rules = m.rules?.items;
  const ruleRows = rules?.length
    ? rules
        .map(
          (r) =>
            `<div class="mem">${esc(r.summary || r.description || r.id)}<span class="mono"><span class="dim">RULE</span><span><span data-act="accept" data-id="${esc(r.id)}">KEEP</span> · <span data-act="dismiss" data-id="${esc(r.id)}">DROP</span></span></span></div>`,
        )
        .join("")
    : empty("No rule waiting for review");
  const profs = m.profiles || [];
  const runList = m.runs?.runs || [];
  const week7 = lastDays(now, 7);
  const runTimes = (name) =>
    runList
      .filter((r) => r.profile === name)
      .map((r) => Date.parse(r.startedAt))
      .filter((at) => at >= week7[0][0]);
  const used = profs
    .map((p) => [p.name, runTimes(p.name).length])
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1]);
  const usedTotal = used.reduce((sum, [, count]) => sum + count, 0);
  const picked =
    profs.find((p) => p.name === m.profile) ||
    profs.find((p) => p.name === used[0]?.[0]) ||
    profs[0];
  const profTiles = profs
    .map(
      (p) =>
        `<button type="button" class="pt" data-prof="${esc(p.name)}" title="${esc(p.description || "")}"${page === "profiles" && p === picked ? ' aria-pressed="true"' : ""}>${profileIcon(p.name)}<span class="n">${esc(profileTitle(p.name))}</span>${page === "profiles" ? `<span class="d" dir="auto">${esc(p.description || "")}</span>` : ""}</button>`,
    )
    .join("");
  const chips = (items) =>
    `<div class="chips">${items.map((x) => `<span>${esc(x)}</span>`).join("")}</div>`;
  const detail = () => {
    if (!picked) return empty("No profile found");
    const times = runTimes(picked.name);
    const can = [
      ...new Set(
        ["skills", "connectors", "mcp", "composio", "plugins", "tools"].flatMap(
          (k) => picked[k] || [],
        ),
      ),
    ];
    const when = [...(picked.triggers || []), ...(picked.signals || [])];
    const part = (title, body) =>
      `<div class="pdp"><span class="mono dim">${title}</span>${body}</div>`;
    return `<div class="pdh">${profileIcon(picked.name, "lg")}<div><b>${esc(profileTitle(picked.name))}</b><span class="dim" dir="auto">${esc(picked.description || "")}</span></div></div>${part(
      "RUNS · 7 DAYS",
      !m.runs
        ? empty("The run ledger is not reachable")
        : times.length
          ? barChart(
              countPerDay(times, week7),
              dayLetters(week7),
              "Runs per day",
            )
          : empty("No run in the last 7 days"),
    )}${can.length ? part("WHAT IT CAN USE", chips(can)) : ""}${when.length ? part("PICKED AUTOMATICALLY FOR", chips(when)) : ""}`;
  };

  // charts
  const days14 = lastDays(now, 14);
  const closed = countPerDay(
    t.filter((x) => x.state === "done").map((x) => x.updatedMs),
    days14,
  );
  const closedTotal = closed.reduce((a, b) => a + b, 0);
  const from = new Date(days14[0][0]).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
  });
  const doneChart = closedTotal
    ? `<div class="chart">${areaChart(closed, `Tasks done per day, ${closedTotal} in 14 days`)}<div class="cx mono dim"><span>${from.toUpperCase()}</span><span>TODAY · ${closed[13]}</span></div></div>`
    : empty("No task done in the last 14 days");
  const mix = [
    ["active", n("active"), "var(--color-accent)"],
    ["in QA", n("in-qa"), "var(--color-status-ok)"],
    ["to do", n("todo"), "var(--color-status-warn)"],
    ["waiting", n("paused", "blocked"), "var(--color-signal-red)"],
    ["done", n("done"), "var(--color-faint)"],
  ];
  const mixTotal = mix.reduce((sum, x) => sum + x[1], 0);
  const mixChart = mixTotal
    ? `<div class="chart">${donutChart(mix, mixTotal, `${mixTotal} tasks by status`)}</div>`
    : empty("No tasks found in the vault");
  const spendDays = (c?.days || []).slice(-7);
  const spendChart = spendDays.length
    ? `<div class="chart">${barChart(
        spendDays.map((d) => d.cost),
        spendDays.map(
          (d) => WEEKDAY[new Date(`${d.key}T00:00:00`).getDay()] ?? "",
        ),
        "Spend per day",
        money,
      )}<div class="cx mono dim"><span>LAST 7 DAYS</span><span>${money(week)}</span></div></div>`
    : empty(m.costPending ? "Loading cost report…" : "Cost report unavailable");
  const busiestChart = usedTotal
    ? `<div class="chart">${used
        .slice(0, 4)
        .map(([name, count]) => {
          const pct = Math.round((count / usedTotal) * 100);
          return `<button type="button" class="busy" data-prof="${esc(name)}" title="${esc(profileTitle(name))} · ${count} runs">${profileIcon(name, "sm")}<span class="pbar"><i style="width:${pct}%"></i></span><span class="mono">${pct}%</span></button>`;
        })
        .join(
          "",
        )}<div class="cx mono dim"><span>RUNS · 7 DAYS</span><span>${usedTotal}</span></div></div>`
    : empty(
        m.runs
          ? "No run under a profile in the last 7 days"
          : "The run ledger is not reachable",
      );

  // ---- assemble: every panel is data, the layout decides where it goes ----
  const S = {
    needs: {
      n: "01",
      title: `NEEDS YOU · ${need.length}`,
      tag: live(m.queue),
      inner: needs,
      cls: need.length ? "fill needs" : "needs",
      key: "needs",
      k: false,
    },
    runs: {
      n: "02",
      title: `RUNNING NOW${runs ? ` · ${liveRuns.length}` : ""}${stuckRuns ? ` · ${stuckRuns} STUCK` : ""}`,
      tag: live(runs),
      inner: runRows + lastRow,
      key: "runs",
      bodyCls: "cap",
    },
    sched: {
      n: "03",
      title: "NEXT IN QUEUE",
      tag: live(sched),
      inner: schedRows,
      key: "sched",
      bodyCls: "cap",
    },
    kpi: {
      n: "04",
      title: "AT A GLANCE",
      tag: LIVE,
      inner: kpi || empty("All tiles are hidden"),
      bodyCls: "kv",
      style: `--kc:${Math.max(1, kpiTiles.length)};--k3:${clamp(kpiTiles.length, 1, 3)};--k2:${clamp(kpiTiles.length, 1, 2)}`,
    },
    done: {
      n: "·",
      title: "WORK DONE · 14 DAYS",
      tag: LIVE,
      inner: doneChart,
    },
    mix: { n: "·", title: "TASK MIX", tag: LIVE, inner: mixChart },
    spend: {
      n: "·",
      title: "SPEND THIS WEEK",
      tag: spendDays.length ? LIVE : m.costPending ? LOADING : NOTWIRED,
      inner: spendChart,
    },
    busiest: {
      n: "·",
      title: "BUSIEST PROFILES",
      tag: live(m.runs),
      inner: busiestChart,
    },
    brief: {
      n: "·",
      title: "TODAY",
      tag: live(m.day),
      inner: briefRows,
      key: "brief",
      bodyCls: "cap",
    },
    cost: {
      n: "05",
      title: "COST",
      tag: c ? LIVE : m.costPending ? LOADING : NOTWIRED,
      inner: costBody,
      key: "cost",
    },
    health: {
      n: "06",
      title: "HEALTH",
      tag: h ? LIVE : m.healthPending ? LOADING : NOTWIRED,
      inner: healthBody,
      key: "health",
    },
    tasks: {
      n: "07",
      title: `TASKS BY STATUS · ${sortedTasks.length}`,
      tag: LIVE,
      inner: taskRows,
      cls: "fill",
      key: "tasks",
    },
    projects: {
      n: "08",
      title: `PROJECTS · ${Object.keys(byProject).length}`,
      tag: LIVE,
      inner: projTable,
      cls: "proj",
      key: "projects",
    },
    activity: {
      n: "09",
      title: `ACTIVITY · ${act.total.toLocaleString()} NOTES / YEAR`,
      tag: LIVE,
      inner: actBody,
      key: "activity",
    },
    hero: {
      bare: `<div class="hero">${orb(need.length ? "needs-you" : "idle")}<div><div class="mono ${need.length ? "red" : "dim"}">${need.length ? "▲ NEEDS YOU" : "◌ IDLE"}</div><div class="mono dim" style="margin-top:3px">PROFILES ${profs.length}</div></div></div>`,
    },
    voice: {
      bare: `<div class="frame" style="flex:none"><div class="vrow mono dim"><span>VOICE MODE</span><span>${PLANNED}</span></div></div>`,
    },
    handled: {
      n: "·",
      title: `HANDLED · ${handled?.length ?? 0}`,
      inner: handledRows,
      key: "handled",
      bodyCls: "cap",
    },
    rules: {
      n: "·",
      title: `RULES INBOX · ${rules?.length ?? 0}`,
      inner: ruleRows,
      key: "rules",
      bodyCls: "cap",
    },
    profiles: {
      n: "·",
      title: `PROFILES · ${profs.length}`,
      inner: profTiles,
      cls: "fill profs",
      key: "profiles",
      bodyCls: "prof",
    },
    // Only on the Profiles page, beside the list.
    profile: {
      n: "·",
      title: "PROFILE",
      inner: detail(),
      key: "profile",
    },
  };
  const box = (id, row, idx = 0) => {
    const s = S[id],
      q = L.p[id] || {};
    // Other pages ignore the sizes stored for Home.
    const sized = home && q.h > 0 && !row;
    const left = q.col === 2 || (row && idx === 1);
    const hx = ed
      ? `<span class="hx" data-lo="hide" data-id="${id}" title="Hide this panel">✕</span>`
      : "";
    const rz = ed
      ? `<div class="rz${left ? " l" : ""}" data-id="${id}" title="Pull to resize · double-click for automatic height"></div>`
      : "";
    if (s.bare)
      return `<div class="pn bare${sized ? " sz" : ""}" data-id="${id}"${sized ? ` style="--h:${q.h}px"` : ""}>${ed ? `<div class="gbar grab" data-grab="${id}"><u class="gp">⠿</u><span class="mono">${PANELS[id].name.toUpperCase()}</span><i></i>${hx}</div>` : ""}${s.bare}${rz}</div>`;
    const body = `<div class="body ${s.bodyCls || ""}"${s.key ? ` data-k="${s.key}"` : ""}${s.style ? ` style="${s.style}"` : ""}>${s.inner}</div>`;
    return `<div class="pn ${s.cls || ""}${sized ? " sz" : ""}" data-id="${id}"${sized ? ` style="--h:${q.h}px"` : ""}>${sec(s.n, s.title, s.tag, s.k !== false, ed ? id : "", hx)}<div class="frame">${body}</div>${rz}</div>`;
  };
  const group = (g) => {
    if (g.length === 1) return box(g[0], false);
    const h = Math.max(...g.map((id) => L.p[id].h));
    return `<div class="row${h > 0 ? " sz" : ""}" style="--cols:${g
      .map((id) => L.p[id].fr + "fr")
      .join(" ")
      .replace(
        /([\d.]+)fr/g,
        "minmax(0,$1fr)",
      )}${h > 0 ? `;--h:${h}px` : ""}">${g.map((id, i) => box(id, true, i)).join("")}</div>`;
  };
  const cols = columnsOf(L);
  const hidden = Object.keys(L.p).filter((id) => L.p[id].hidden);
  const strip = [
    on("top", "svc")
      ? `<span${fa("top", "svc")}><s class="${svc?.running ? "ok" : ""}"></s>${svc?.running ? "SERVICE OK" : "SERVICE DOWN"}</span>`
      : "",
    on("top", "profiles")
      ? `<span${fa("top", "profiles")}><s></s>PROFILES ${profs.length}</span>`
      : "",
    on("top", "pause")
      ? `<span${fa("top", "pause")}><s></s>${m.pause?.paused ? "PAUSED" : "PAUSE OFF"}</span>`
      : "",
    on("top", "today")
      ? `<span${fa("top", "today")}><s></s>TODAY ${money(today)}${cap ? " / $" + cap : ""}</span>`
      : "",
    need.length ? `<span class="red">▲ ${need.length} NEED YOU</span>` : "",
  ].join("");
  const cur = JSON.stringify(normLayout(rawLayout));
  const tcard = (key, name, note, layout, user) =>
    `<div class="tc${JSON.stringify(normLayout(layout)) === cur ? " on" : ""}" data-lo="tapply" data-id="${esc(key)}" title="${esc(note)}">${thumb(layout)}<span class="mono">${esc(name.toUpperCase())}</span>${user ? `<i class="td" data-lo="tdel" data-id="${esc(key)}" title="Delete this template">✕</i>` : ""}</div>`;
  const tpls =
    TEMPLATES.map((t) =>
      tcard("b:" + t.id, t.name, t.note, t.layout, false),
    ).join("") +
    Object.entries(userTpls || {})
      .map(([k, v]) => tcard("u:" + k, k, "Your saved layout", v, true))
      .join("");
  const tb = ed
    ? `<div class="etb mono"><div class="er"><b>CUSTOMIZE</b><span class="dim">Drag a title to move a panel · pull a corner to resize · click a field to show or hide it</span><span class="grow"></span><span class="eb x" data-lo="resetall">${edit.confirm ? "CLICK AGAIN TO RESET" : "RESET ALL"}</span><span class="eb" data-lo="cancel" title="Close and undo every change made since CUSTOMIZE was opened">✕ CANCEL</span><span class="eb on" data-lo="done" title="Keep the changes">DONE</span></div>
<div class="er"><span class="lbl">TEMPLATES</span><div class="tpls">${tpls}</div><span class="grow"></span><input class="tn" placeholder="Name this layout" maxlength="24" spellcheck="false"><span class="eb" data-lo="tsave">SAVE AS TEMPLATE</span></div>${
        hidden.length
          ? `
<div class="er"><span class="lbl">HIDDEN</span>${hidden.map((id) => `<span class="eb" data-lo="show" data-id="${id}">+ ${PANELS[id].name}</span>`).join("")}</div>`
          : ""
      }</div>`
    : "";
  const cw = `--w0:${L.colW[0]}px;--w1:${L.colW[1]}px`;
  const gear = `<circle cx="8" cy="8" r="2.2"/><circle cx="8" cy="8" r="4.6"/><path d="M8 1.2v1.6M8 13.2v1.6M1.2 8h1.6M13.2 8h1.6M3.2 3.2l1.1 1.1M11.7 11.7l1.1 1.1M3.2 12.8l1.1-1.1M11.7 4.3l1.1-1.1"/>`;
  const navItem = (attrs, paths, label, badge = "") =>
    `<button type="button" class="ni" ${attrs}>${icon(paths)}<span class="nl">${label}</span>${badge}</button>`;
  const plug = `<path d="M6 1.5v3M10 1.5v3M4 4.5h8V7a4 4 0 0 1-8 0zM8 11v3.5"/>`;
  const pageItem = (id) =>
    navItem(
      `data-page="${id}" title="${PAGES[id].label}"${id === page && !m.settingsOpen ? ' aria-current="page"' : ""}`,
      PAGES[id].icon,
      PAGES[id].label,
      id === "approvals" && need.length
        ? `<i class="badge">${need.length}</i>`
        : "",
    );
  const settings = m.settings
    ? navItem(
        `data-lo="settings" title="${esc(m.settingsTitle || "Settings")}"${m.settingsOpen && !(m.app && m.settingsPages?.length) ? ' aria-current="page"' : ""}`,
        gear,
        "Settings",
      )
    : "";
  const brand = `<div class="brand">${orb(need.length ? "needs-you" : "idle")}<b class="nl">Ocean</b></div>`;
  let nav = `<nav class="nav" aria-label="Ocean">${brand}${Object.keys(PAGES).filter(offered).map(pageItem).join("")}${settings}</nav>`;
  if (m.app) nav = appNav(m, { brand, pageItem, offered, navItem, settings });
  if (m.app && home)
    return `<div class="cq"><div class="shell">${nav}<div class="view">${TIDE_SLOT}</div></div></div>`;
  if (m.app && TIDE_PAGES.includes(page))
    return `<div class="cq"><div class="shell">${nav}<div class="view">${PAGE_SLOT}</div></div></div>`;
  const title = home ? greeting(now) : PAGES[page].label;
  const subtitle = home ? homeLine(m) : PAGES[page].sub;
  const acts =
    ed || !home
      ? ""
      : `<div class="acts"><span class="eb" data-lo="edit" role="button" title="Resize, move and hide panels and fields">CUSTOMIZE</span></div>`;
  const columns = home
    ? cols.map(
        (col, ci) =>
          `<div class="col" data-c="${ci}">${col.map(group).join("")}</div>`,
      )
    : PAGES[page].cols.map(
        (ids) =>
          `<div class="col">${ids.map((id) => box(id, false)).join("")}</div>`,
      );
  return `<div class="cq"><div class="shell">${nav}<div class="view"><div class="oh${ed ? " editing" : ""}${m.letterCase === "sentence" ? " sc" : ""}">
<div class="top"><div class="who">${m.app ? "" : `<div class="mono dim">${dateStr} · OCEAN · ${m.status ? "CONNECTED" : "OFFLINE"}</div>`}<h1>${title}</h1><div class="dim">${subtitle}</div></div>
${home ? `<div class="strip mono">${strip}</div>` : ""}${acts}</div>
${tb}
<div class="main${home ? "" : ` page n${columns.length} on-${page}`}"${home ? ` style="${cw}"` : ""}>
${page === "files" ? VAULT_SLOT : page === "meetings" ? MEETINGS_SLOT : columns.join("\n")}
${ed ? `<div class="cdiv" data-c="0" title="Drag to change the left column width"></div><div class="cdiv r" data-c="1" title="Drag to change the right column width"></div>` : ""}
</div>
${m.app ? "" : `<div class="foot mono"><span class="tchip" data-lo="theme" title="Switch theme: auto follows Obsidian">THEME · ${esc(String(m.theme || "auto").toUpperCase())}</span><span class="tchip" data-lo="case" title="Switch labels between UPPERCASE and Sentence case">LETTERS · ABC</span><span style="margin-inline-start:auto"><span class="live">● LIVE</span> = real number · <span class="samp">◌ NOT WIRED / PLANNED</span> = no data yet</span><span>V3</span></div>`}
</div></div></div></div>`;
}
