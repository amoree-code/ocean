// The app's pages in the Tide design (T-355 step 7): My day, Approvals, Work, Profiles, Memory,
// Connections, Skills and Tools. Home is Orbit (tide.js); Files and Meetings have their own
// files. Obsidian keeps the panel pages. Real data only: a list with nothing in it says so.
// Clicks are `data-tp="op:arg"`, typing is `data-tpin="key"`; both land in pagesAct/pagesInput.

const PAGE_SLOT = "<!--tide-page-->";
const TIDE_PAGES = [
  "day",
  "approvals",
  "work",
  "profiles",
  "memory",
  "links",
  "skills",
  "tools",
];

const tpState = (m) => (m.tp ??= {});
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const ICONS = {
  spark:
    '<path d="M8 2v3M8 11v3M2 8h3M11 8h3M4 4l2 2M10 10l2 2M4 12l2-2M10 6l2-2"/>',
  check: '<path d="m3 8.5 3.2 3.2L13 4.8"/>',
  list: '<path d="M3 4.5h10M3 8h10M3 11.5h6"/>',
  doc: '<path d="M4 2h5l3 3v9H4z"/><path d="M9 2v3h3"/>',
  clock: '<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3l2 1.5"/>',
  money:
    '<circle cx="8" cy="8" r="5.5"/><path d="M9.8 6.2c-.4-.6-1-.9-1.8-.9-1 0-1.8.5-1.8 1.3 0 1.8 3.6.9 3.6 2.7 0 .8-.8 1.4-1.8 1.4-.9 0-1.6-.4-2-1M8 4v1.3M8 10.7V12"/>',
  layers: '<path d="M8 2.5 14 5.5 8 8.5 2 5.5zM2 8.5l6 3 6-3M2 11l6 3 6-3"/>',
  link: '<path d="M7 9a2.5 2.5 0 0 0 3.5 0l2-2A2.5 2.5 0 0 0 9 3.5l-.7.7M9 7a2.5 2.5 0 0 0-3.5 0l-2 2A2.5 2.5 0 0 0 7 12.5l.7-.7"/>',
  wave: '<path d="M2 8c1.5 0 1.5-4 3-4s1.5 8 3 8 1.5-8 3-8 1.5 4 3 4"/>',
  bolt: '<path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z"/>',
  plug: '<path d="M6 1.5v3M10 1.5v3M4 4.5h8V7a4 4 0 0 1-8 0zM8 11v3.5"/>',
  book: '<path d="M3 3h4a1 1 0 0 1 1 1v9a1 1 0 0 0-1-1H3zM13 3H9a1 1 0 0 0-1 1v9a1 1 0 0 1 1-1h4z"/>',
  play: '<path d="M5 3.5v9l7-4.5z"/>',
  search: '<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/>',
  user: '<circle cx="8" cy="5.5" r="2.7"/><path d="M3 13.5c.6-2.6 2.6-3.9 5-3.9s4.4 1.3 5 3.9"/>',
};
const tIcon = (name) =>
  `<span class="tic" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ICONS.doc}</svg></span>`;
const tChip = (text, tone = "") =>
  `<span class="tbadge${tone ? ` ${tone}` : ""}">${esc(text)}</span>`;
const tbtn = (label, op, kind = "", extra = "") =>
  `<button type="button" class="tbtn${kind ? ` ${kind}` : ""}" data-tp="${esc(op)}"${extra}>${esc(label)}</button>`;
const trow = (ico, title, sub, right = "", on = false) =>
  `<div class="trow${on ? " on" : ""}">${ico ? tIcon(ico) : ""}<div class="tmid"><b dir="auto">${esc(title)}</b>${sub ? `<small dir="auto">${esc(sub)}</small>` : ""}</div>${right ? `<div class="tend">${right}</div>` : ""}</div>`;
const tcard = (title, body, tools = "", cls = "") =>
  `<section class="tcard${cls ? ` ${cls}` : ""}">${title || tools ? `<div class="tcardh">${title ? `<h2>${esc(title)}</h2>` : ""}${tools ? `<div class="tools">${tools}</div>` : ""}</div>` : ""}${body}</section>`;
const tnone = (text) => `<p class="tnone">${esc(text)}</p>`;
const tsearch = (key, value, placeholder) =>
  `<label class="tsearch">${tIcon("search")}<input type="search" data-tpin="${key}" value="${esc(value || "")}" placeholder="${esc(placeholder)}" spellcheck="false"></label>`;
const tpage = (title, sub, actions, body, cls = "") =>
  `<div class="tp${cls ? ` ${cls}` : ""}" data-k="tp"><header class="tph"><div><h1>${esc(title)}</h1><p>${esc(sub)}</p></div>${actions ? `<div class="tpa">${actions}</div>` : ""}</header>${body}</div>`;
const dayStart = (now) => {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
const when = (iso, now) => {
  const t = Date.parse(iso);
  if (!t) return "";
  const start = dayStart(now);
  const day =
    t >= start && t < start + 864e5
      ? "Today"
      : t >= start + 864e5 && t < start + 2 * 864e5
        ? "Tomorrow"
        : new Date(t).toLocaleDateString("en-GB", {
            weekday: "short",
            day: "numeric",
            month: "short",
          });
  return `${day} ${clock(t)}`;
};
const every = (ms) => {
  const h = ms / 36e5;
  return !ms
    ? ""
    : h < 1
      ? `every ${Math.round(ms / 6e4)} min`
      : h === 24
        ? "daily"
        : h === 168
          ? "weekly"
          : h < 24
            ? `every ${Math.round(h)} h`
            : `every ${Math.round(h / 24)} days`;
};
// A small line chart for a card: 160 × 40.
function tSpark(values) {
  if (!values.length || !values.some(Boolean)) return "";
  const max = Math.max(...values, 1);
  const pts = values.map(
    (v, i) =>
      `${((i * 160) / Math.max(1, values.length - 1)).toFixed(1)} ${(37 - (v / max) * 32).toFixed(1)}`,
  );
  return `<svg class="tspark" aria-hidden="true" viewBox="0 0 160 40" preserveAspectRatio="none"><path class="f" d="M${pts.join(" L")} L160 40 L0 40Z"/><path class="l" d="M${pts.join(" L")}"/></svg>`;
}
const runTone = (r, now) =>
  FINISHED.test(r.state)
    ? "ok"
    : /fail|error|cancel/.test(r.state)
      ? "bad"
      : runStuck(r, now)
        ? "warn"
        : "info";
const runWord = (r, now) =>
  RUNNING.test(r.state) && runStuck(r, now)
    ? "Stuck"
    : String(r.state || "").replace(/^\w/, (c) => c.toUpperCase());

// The morning plan is written once a day; a task closed since then is left out of it.
function openPlan(m) {
  const done = new Set((m.done || []).map((t) => t.id));
  for (const t of m.tasks || []) done.delete(t.id);
  return (m.day?.morning || []).map((s) => {
    const items = s.items.filter(
      (i) => !done.has(String(i).match(/\b[A-Z]{1,6}-\d+\b/)?.[0]),
    );
    return { ...s, items, total: s.total - (s.items.length - items.length) };
  });
}

// ---- My day ----
function pageDay(m) {
  const now = m.now;
  const start = dayStart(now);
  const end = start + 864e5;
  const rows = [];
  const need = m.queue?.items ?? [];
  if (need.length)
    rows.push({
      at: now,
      ico: "check",
      title:
        need.length === 1
          ? "1 action waits for you"
          : `${need.length} actions wait for you`,
      sub: need
        .map((q) => q.action?.op)
        .filter(Boolean)
        .slice(0, 2)
        .join(" · "),
      act: tbtn("Review", "page:approvals", "pri"),
    });
  for (const r of m.runs?.runs || []) {
    const t = Date.parse(r.startedAt);
    if (t < start || t >= end) continue;
    rows.push({
      at: t,
      ico: r.source === "schedule" ? "clock" : "bolt",
      title: runName(r),
      sub: `${profileTitle(r.profile || "default")} · ${runWord(r, now)}${r.costUsd ? ` · $${r.costUsd.toFixed(2)}` : ""}`,
      act: tChip(runWord(r, now), runTone(r, now)),
    });
  }
  for (const s of m.schedule || []) {
    const t = Date.parse(s.nextRunAt);
    if (!s.enabled || t < now || t >= end) continue;
    rows.push({
      at: t,
      ico: "clock",
      title: s.id,
      sub: `${profileTitle(s.profile || "default")} · ${every(s.intervalMs)}`,
      act: tbtn("Ask now", `ask:Run ${s.id} now`),
    });
  }
  for (const x of m.meetingList || []) {
    const t = Date.parse(x.date);
    if (t < start || t >= end) continue;
    rows.push({
      at: t,
      ico: "wave",
      title: x.title,
      sub: `Meeting${x.duration ? ` · ${x.duration}` : ""}`,
      act: tbtn("Read", "page:meetings"),
    });
  }
  rows.sort((a, b) => a.at - b.at);
  const timeline = rows.length
    ? rows
        .map(
          (r) =>
            `<div class="tline${r.at <= now ? " past" : ""}"><time>${r.at === now && rows[0] === r && need.length ? "Now" : clock(r.at)}</time>${trow(r.ico, r.title, r.sub, r.act)}</div>`,
        )
        .join("")
    : tnone("Nothing has run and nothing is scheduled for the rest of today.");
  const focus = openPlan(m).map((sec) =>
    tcard(
      sec.title,
      sec.items.length
        ? `<ul class="tlist">${sec.items.map((i) => `<li dir="auto">${esc(titleFirst(i).filter(Boolean).join(" · "))}</li>`).join("")}</ul>${sec.total > sec.items.length ? `<small class="tdim">and ${sec.total - sec.items.length} more</small>` : ""}`
        : tnone("Nothing here today."),
    ),
  );
  // Areas: what moved over the last two weeks.
  const days = lastDays(now, 14);
  const t = m.tasks || [];
  const live = t.filter((x) =>
    ["active", "in-qa", "todo", "open"].includes(x.state),
  );
  const runsPerDay = countPerDay(
    (m.runs?.runs || []).map((r) => Date.parse(r.startedAt)),
    days,
  );
  const cost = m.cost?.days?.map((d) => d.cost) ?? [];
  const week = cost.slice(-7).reduce((a, b) => a + b, 0);
  const notes = (m.activity?.levels || []).slice(-14);
  const mem = m.memory || [];
  const memWeek = mem.filter(
    (r) => Date.parse(r.updated) > now - 7 * 864e5,
  ).length;
  const area = (ico, name, line, values, page) =>
    `<button type="button" class="tarea" data-tp="page:${page}">${tIcon(ico)}<b>${name}</b><small>${esc(line)}</small>${tSpark(values) || '<span class="tspark none"></span>'}</button>`;
  const areas = `<div class="tareas">${[
    area(
      "list",
      "Work",
      `${plural(live.length, "open task")}`,
      runsPerDay,
      "work",
    ),
    area(
      "money",
      "Money",
      m.cost ? `$${week.toFixed(2)} spent this week` : "Spend not read yet",
      cost,
      "work",
    ),
    area(
      "layers",
      "Memory",
      `${plural(memWeek, "record")} saved this week`,
      notes,
      "memory",
    ),
    area(
      "wave",
      "Meetings",
      `${plural((m.meetingList || []).length, "recording")}`,
      countPerDay(
        (m.meetingList || []).map((x) => Date.parse(x.date)),
        days,
      ),
      "meetings",
    ),
  ].join("")}</div>`;
  const say = [
    "What needs me today?",
    "Summarise what ran today",
    "Plan tomorrow",
    "Draft my evening review",
    "What did I spend this week?",
  ]
    .map(
      (q) =>
        `<button type="button" class="tsay" data-tp="ask:${esc(q)}">${esc(q)}</button>`,
    )
    .join("");
  const date = new Date(now).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  return tpage(
    "My day",
    `${date}. One assistant for work, money, study and life.`,
    tbtn("Ask Ocean", "ask:", "pri"),
    `<div class="tcols tc-day"><div class="tcol"><div class="ttimeline">${timeline}</div>${focus.join("")}</div><div class="tcol"><h2 class="tlabel">Areas</h2>${areas}${tcard("You can also say", `<div class="tsays">${say}</div>`)}</div></div>`,
  );
}

// ---- Approvals ----
const RISK_TEXT = {
  reversible: ["Can be undone", "Hard to undo"],
  money: ["Spends no money", "Spends money"],
  recipient: ["Known recipient", "Reaches a new person"],
  confidence: ["Ocean is sure", "Ocean is not sure"],
};
function pageApprovals(m) {
  const now = m.now;
  const S = tpState(m);
  const need = m.queue?.items ?? [];
  const sel = need.find((q) => q.actionId === S.why) || need[0];
  const cards = need.length
    ? need
        .map((q) => {
          const a = q.action || {};
          const sig = OceanRisk.signals(q);
          const worst = sig.find((x) => x.bad);
          return `<article class="tq${q === sel ? " on" : ""}"><div class="tqh">${worst ? tChip(RISK_TEXT[worst.key]?.[1] || worst.label, "warn") : tChip("Low risk", "ok")}<small>${esc(profileTitle(a.profile || "default"))} · ${ago(q.queuedAt, now)}</small></div><b dir="auto">${esc(a.op || "Action")}${a.target ? ` → ${esc(a.target)}` : ""}</b>${a.reason ? `<p dir="auto">${esc(a.reason)}</p>` : ""}<div class="tqa"><button type="button" class="tbtn pri" data-act="approve" data-id="${esc(q.actionId)}">Approve</button><button type="button" class="tbtn" data-act="reject" data-id="${esc(q.actionId)}">Reject</button>${tbtn("Why?", `why:${q.actionId}`, "line")}</div></article>`;
        })
        .join("")
    : `<div class="tcalm">${tIcon("check")}<b>Nothing waits for you.</b><small>Safe actions run on their own; only risky ones stop here.</small></div>`;
  const why = sel
    ? tcard(
        "Why this one asks",
        OceanRisk.signals(sel)
          .map((x) =>
            trow(
              x.bad ? "bolt" : "check",
              RISK_TEXT[x.key]?.[x.bad ? 1 : 0] || x.label,
              x.label.toLowerCase().replace(/^\w/, (c) => c.toUpperCase()),
              tChip(x.bad ? "Yes" : "No", x.bad ? "warn" : "ok"),
            ),
          )
          .join(""),
      )
    : "";
  const done = (m.actions?.items || []).slice(0, 12);
  const handled = tcard(
    "Handled recently",
    done.length
      ? done
          .map((x) =>
            trow(
              x.state === "rejected" ? "bolt" : "check",
              `${x.op || x.action?.op || "Action"}${x.target || x.action?.target ? ` → ${x.target || x.action?.target}` : ""}`,
              [x.state, ago(x.decidedAt || x.updatedAt || x.at, now)]
                .filter(Boolean)
                .join(" · "),
              x.undoable || x.reversible
                ? `<button type="button" class="tbtn line" data-act="undo" data-id="${esc(x.id || x.actionId)}">Undo</button>`
                : "",
            ),
          )
          .join("")
      : tnone("No decisions yet."),
  );
  const paused = m.pause?.paused;
  return tpage(
    "Approvals",
    "Only risky actions wait for you.",
    paused ? tbtn("Resume all", "resume", "pri") : tbtn("Pause all", "pause"),
    `<div class="tcols"><div class="tcol">${cards}</div><div class="tcol">${why}${handled}</div></div>`,
  );
}

// ---- Work: the page used most. The task board first, then what runs and what is next. ----
// The columns carry Ocean's own state names, so the app says what the task file says.
const BOARD = [
  ["active", "Active", ["active", "in-progress", "doing"]],
  ["todo", "Todo", ["todo", "open", "planned", "ready"]],
  ["in-qa", "In QA", ["in-qa", "review", "qa"]],
  ["blocked", "Blocked", ["blocked", "waiting"]],
  ["paused", "Paused", ["paused"]],
  ["done", "Done", ["done", "closed", "complete", "completed"]],
];
const stuckRuns = (m) =>
  (m.runs?.runs || []).filter(
    (r) => RUNNING.test(r.state) && runStuck(r, m.now),
  );
function pageWork(m) {
  const now = m.now;
  const S = tpState(m);
  const runs = m.runs?.runs || [];
  const running = runs.filter(
    (r) => RUNNING.test(r.state) && !runStuck(r, now),
  );
  const stuck = stuckRuns(m);
  const today = runs.filter(
    (r) => FINISHED.test(r.state) && Date.parse(r.updatedAt) >= dayStart(now),
  );
  const failed = runs.filter(
    (r) =>
      /fail|error/.test(r.state) && Date.parse(r.updatedAt) > now - 7 * 864e5,
  );
  const spend = (m.cost?.days || []).slice(-7).reduce((a, d) => a + d.cost, 0);
  const stat = (n, label, tone, op) =>
    `<button type="button" class="tstat ${tone}" data-tp="${op}"><b>${n}</b><small>${label}</small></button>`;
  const stats = `<div class="tstats tight">${[
    stat(running.length, "Running", "info", "runs:live"),
    stat(
      (m.queue?.items || []).length,
      "Waiting for you",
      "warn",
      "page:approvals",
    ),
    stat(today.length, "Runs done today", "ok", "runs:done"),
    stat(
      failed.length,
      "Failed this week",
      failed.length ? "bad" : "",
      "runs:failed",
    ),
    stat(
      m.cost ? `$${spend.toFixed(2)}` : "…",
      "Spent this week",
      "",
      "runs:all",
    ),
  ].join("")}</div>`;

  // Runs that never said they ended: one line for all of them, not a card each.
  const banner = stuck.length
    ? `<div class="tbanner" role="status"><span><b>${plural(stuck.length, "run")} stopped without finishing.</b> Clearing marks ${stuck.length === 1 ? "it" : "them"} cancelled.</span><span class="tools">${tbtn("Show", "runs:stuck", "line small")}${S.confirmClear ? tbtn(`Yes, clear ${stuck.length}`, "clearstuck", "pri small") + tbtn("Keep", "clearstuck:off", "line small") : tbtn("Clear all", "clearstuck:ask", "small")}</span></div>`
    : "";

  // Runs: the filter chosen from the numbers above.
  const filter = S.runs || "live";
  const shown = (
    {
      live: running,
      stuck,
      done: today,
      failed,
      all: runs.slice(0, 30),
    }[filter] || running
  ).slice(0, 12);
  const runCard = (r) => {
    const tone = runTone(r, now);
    const start = Date.parse(r.startedAt);
    const stop = Date.parse(r.updatedAt);
    const mins = Math.max(
      1,
      Math.round(((RUNNING.test(r.state) ? now : stop) - start) / 6e4),
    );
    const span = mins < 60 ? `${mins} min` : `${Math.round(mins / 60)} h`;
    // Only a workflow run can be retried; a stuck run is still open, so it is ended instead.
    const button = (op, text) =>
      `<button type="button" class="tbtn line small" data-act="${op}" data-id="${esc(r.runId)}">${text}</button>`;
    const act =
      tone === "warn"
        ? button("cancel", "Clear")
        : tone === "bad" && r.source === "workflow"
          ? button("retry", "Retry")
          : tone === "info"
            ? button("cancel", "Stop")
            : "";
    return `<article class="trun">${trow(r.source === "schedule" ? "clock" : "bolt", runName(r), `${profileTitle(r.profile || "default")} · ${r.source || "run"} · ${span}${r.costUsd ? ` · $${r.costUsd.toFixed(2)}` : ""}${r.taskId ? ` · ${r.taskId}` : ""}`, tChip(runWord(r, now), tone) + act)}${tone === "info" ? '<div class="tbar go"><i></i></div>' : ""}</article>`;
  };
  const runsCard = tcard(
    {
      live: "Running now",
      stuck: "Stuck",
      done: "Done today",
      failed: "Failed this week",
      all: "Recent runs",
    }[filter],
    shown.length
      ? shown.map(runCard).join("")
      : tnone(filter === "live" ? "Nothing is running." : "No runs here."),
    filter === "live" ? "" : tbtn("Back to running", "runs:live", "line small"),
  );

  // Coming up.
  const next = (m.schedule || [])
    .filter((s) => s.enabled)
    .sort((a, b) => Date.parse(a.nextRunAt) - Date.parse(b.nextRunAt))
    .slice(0, 6);
  const coming = tcard(
    "Coming up",
    next.length
      ? next
          .map((s) =>
            trow(
              "doc",
              s.id,
              `${when(s.nextRunAt, now)} · ${profileTitle(s.profile || "default")} · ${every(s.intervalMs)}`,
              tbtn("Ask now", `ask:Run ${s.id} now`, "line small"),
            ),
          )
          .join("")
      : tnone("Nothing is scheduled."),
  );

  // The board: every task, by state, one project or all. Finished ones come from the archive.
  const archived = m.done || [];
  const tasks = (m.tasks || []).concat(archived);
  const projects = [...new Set(tasks.map((x) => x.project))].sort();
  const project = projects.includes(S.project) ? S.project : "";
  const q = (S.q || "").toLowerCase();
  const mine = tasks.filter(
    (x) =>
      x.state !== "cancelled" &&
      (!project || x.project === project) &&
      (!q || `${x.id} ${x.title}`.toLowerCase().includes(q)),
  );
  // With no filter the Done number is the whole archive, not only the cards fetched.
  const unseen =
    project || q ? 0 : Math.max(0, (m.doneCount || 0) - archived.length);
  const col = ([key, label, states]) => {
    const list = mine
      .filter(
        (x) =>
          states.includes(x.state) ||
          (key === "todo" && !BOARD.some((b) => b[2].includes(x.state))),
      )
      .sort((a, b) => (b.updatedMs || 0) - (a.updatedMs || 0));
    const total = list.length + (key === "done" ? unseen : 0);
    const cap = key === "done" && !S.allDone ? 8 : 60;
    const cards = list
      .slice(0, cap)
      .map(
        (x) =>
          `<button type="button" class="ttask${S.task?.id === x.id && S.task?.project === x.project ? " on" : ""}" data-tp="task:${esc(x.project)}/${esc(x.id)}"><span class="ttask-h"><span class="tid">${esc(x.id)}</span><small>${x.updatedMs ? ago(new Date(x.updatedMs).toISOString(), now) : ""}</small></span><b dir="auto">${esc(x.title)}</b>${project ? "" : `<small class="ttask-p">${esc(x.project)}</small>`}</button>`,
      )
      .join("");
    const more =
      list.length > cap
        ? tbtn(`Show ${list.length}`, "alldone", "line small")
        : "";
    return `<div class="tboard-col ${key}"><div class="tboard-h"><span>${label}</span><i>${total}</i></div><div class="tboard-list" data-k="board-${key}">${cards || '<p class="tnone">None</p>'}${more}</div></div>`;
  };
  const projectChips = [""]
    .concat(projects)
    .map(
      (p) =>
        `<button type="button" class="tpill" data-tp="project:${esc(p)}" aria-pressed="${p === project}">${esc(p || "All projects")}</button>`,
    )
    .join("");
  const adding = S.adding
    ? `<div class="tadd"><input data-tpin="newTask" value="${esc(S.newTask || "")}" placeholder="What needs doing?" maxlength="200" spellcheck="false">${tbtn("Create", "addtask", "pri")}${tbtn("Cancel", "adding:off", "line")}</div>`
    : "";
  const board = tcard(
    "Tasks",
    `<div class="tfilters">${tsearch("q", S.q, "Find a task")}<div class="tpills">${projectChips}</div></div>${adding}<div class="tboard">${BOARD.map(col).join("")}</div>`,
    tbtn("New task", "adding:on", "pri small"),
    "wide",
  );
  const paused = m.pause?.paused;
  return (
    tpage(
      "Work",
      paused
        ? "Ocean is paused: nothing new starts until you resume."
        : "Your tasks, what is running and what comes next.",
      `${paused ? tbtn("Resume all", "resume", "pri") : tbtn("Pause all", "pause")}${tbtn("Ask Ocean", "ask:", "pri")}`,
      `${stats}${banner}${board}<div class="tcols tc-work"><div class="tcol">${runsCard}</div><div class="tcol">${coming}</div></div>`,
      "tp-work",
    ) + taskDrawer(m)
  );
}

// The task opened from the board, as its file reads: rendered, or edited in place.
function taskDrawer(m) {
  const T = tpState(m).task;
  if (!T) return "";
  const head = `<div class="tdh"><div><h2 dir="auto">${esc(T.title || T.id)}</h2><span class="tid">${esc(T.id)} · ${esc(T.project)}</span></div><div class="tools">${
    T.file && T.mode !== "edit" ? tbtn("Edit", "taskedit", "line") : ""
  }${T.mode === "edit" ? tbtn("Save", "tasksave", "pri") + tbtn("Cancel", "taskedit:off", "line") : ""}${tbtn("Ask about it", `ask:About ${T.id}: `, "line")}<button type="button" class="tbtn line" data-tp="taskclose" aria-label="Close">✕</button></div></div>`;
  let body;
  if (T.error) body = `<div class="vwarn" role="alert">${esc(T.error)}</div>`;
  else if (!T.file) body = tnone("Loading…");
  else if (T.mode === "edit")
    body = `<textarea class="tdedit" data-tpin="taskDraft" spellcheck="false" dir="auto">${esc(T.draft ?? T.file.content)}</textarea>`;
  else {
    const { fields, body: text } = vaultParts(T.file.content);
    const meta = fields
      .filter(([k]) =>
        ["state", "project", "opened", "updated", "class", "verified"].includes(
          k,
        ),
      )
      .map(
        ([k, v]) =>
          `<span><small>${esc(k)}</small><b>${esc(String(v))}</b></span>`,
      )
      .join("");
    body = `${meta ? `<div class="tdmeta">${meta}</div>` : ""}<div class="vdoc read tddoc">${vaultMarkdown(text)}</div>`;
  }
  return `<div class="tdrawer-veil" data-tp="taskclose"></div><aside class="tdrawer" role="dialog" aria-label="${esc(T.id)}" data-k="drawer-${esc(T.id)}">${head}${body}</aside>`;
}

// ---- Profiles ----
// The profiles whose own words match what the person typed, best first. A trigger counts for
// more than a word of the description; nothing is sent anywhere.
function profilesFor(list, text) {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [];
  if (!words.length) return [];
  const said = ` ${text.toLowerCase()} `;
  return list
    .map((p) => {
      const hits = (p.triggers || []).filter((t) =>
        new RegExp(
          `(^|[^\\p{L}\\p{N}])${String(t)
            .toLowerCase()
            .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
          "u",
        ).test(said),
      );
      const about = `${p.name} ${p.description}`.toLowerCase();
      const score =
        hits.length * 3 +
        words.filter((w) => w.length > 3 && about.includes(w)).length;
      return { p, score, hits };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
}
function pageProfiles(m) {
  const now = m.now;
  const S = tpState(m);
  const list = m.profiles || [];
  const order = profileOrder(m);
  const runs = m.runs?.runs || [];
  const q = (S.pq || "").toLowerCase();
  const kinds = [...new Set(list.map((p) => p.kind).filter(Boolean))].sort();
  const kind = kinds.includes(S.kind) ? S.kind : "";
  const shown = list.filter(
    (p) =>
      (!kind || p.kind === kind) &&
      (!q ||
        `${p.name} ${p.description} ${(p.skills || []).join(" ")} ${(p.triggers || []).join(" ")}`
          .toLowerCase()
          .includes(q)),
  );
  const chosen =
    list.find((p) => p.name === m.profile) ||
    list.find((p) => p.name === order.current) ||
    list[0];
  const days = lastDays(now, 14);
  const runsOf = (name) => runs.filter((r) => r.profile === name);
  const costOf = (name) =>
    runsOf(name).reduce((a, r) => a + (r.costUsd || 0), 0);
  const tint = (name) => `style="--pc:${profileLook(name)[1]}"`;
  const use = (name, text = "") => `ask:Use the ${name} profile: ${text}`;

  // Say what you need; see who would take it.
  const need = S.need || "";
  const found = profilesFor(list, need);
  const answer = !need.trim()
    ? '<small class="tdim">Type a job in your own words, for example "fix a slow database query".</small>'
    : found.length
      ? `<div class="tmatches">${found.map(({ p, hits }, i) => `<button type="button" class="tmatch${i ? "" : " best"}" ${tint(p.name)} data-tp="${esc(use(p.name, need))}">${profileIcon(p.name)}<span><b>${esc(profileTitle(p.name))}</b><small>${hits.length ? `matches ${esc(hits.slice(0, 3).join(", "))}` : "close by description"}</small></span><i>${i ? "Use" : "Start"}</i></button>`).join("")}</div>`
      : `<small class="tdim">No profile names that. ${tbtn("Ask Ocean anyway", `ask:${need}`, "line small")}</small>`;
  const asker = `<section class="tneed"><label for="tneed">What do you want to do?</label><input id="tneed" class="tneed-in" data-tpin="need" value="${esc(need)}" placeholder="Describe the job…" autocomplete="off" spellcheck="false" dir="auto">${answer}</section>`;

  // The ones actually used come first.
  const used = list
    .filter((p) => runsOf(p.name).length)
    .sort((a, b) => runsOf(b.name).length - runsOf(a.name).length)
    .slice(0, 4);
  const favourites =
    used.length && !q && !kind
      ? `<h3 class="tsec">You use most</h3><div class="tfavs">${used
          .map(
            (p) =>
              `<button type="button" class="tfav${p === chosen ? " on" : ""}" ${tint(p.name)} data-prof="${esc(p.name)}">${profileIcon(p.name)}<b>${esc(profileTitle(p.name))}</b><small>${plural(runsOf(p.name).length, "run")}</small>${tSpark(
                countPerDay(
                  runsOf(p.name).map((x) => Date.parse(x.startedAt)),
                  days,
                ),
              )}</button>`,
          )
          .join("")}</div>`
      : "";
  const chips = [""]
    .concat(kinds)
    .map(
      (k) =>
        `<button type="button" class="tpill" data-tp="kind:${esc(k)}" aria-pressed="${k === kind}">${esc(k ? `${k[0].toUpperCase()}${k.slice(1)}s` : "All")}</button>`,
    )
    .join("");
  const grid = shown
    .map(
      (p) =>
        `<button type="button" class="tprof${p === chosen ? " on" : ""}" ${tint(p.name)} data-prof="${esc(p.name)}">${profileIcon(p.name)}<b>${esc(profileTitle(p.name))}</b><small dir="auto">${esc(p.description || "")}</small>${p.name === order.current ? tChip("In use", "ok") : ""}</button>`,
    )
    .join("");
  let detail = "";
  if (chosen) {
    const r = runsOf(chosen.name);
    const per = countPerDay(
      r.map((x) => Date.parse(x.startedAt)),
      days,
    );
    const ok = r.filter((x) => FINISHED.test(x.state)).length;
    const bad = r.filter((x) => /fail|error/.test(x.state)).length;
    const pills = (items) =>
      `<div class="tpills">${items.map((x) => `<span class="tpill">${esc(x)}</span>`).join("")}</div>`;
    const part = (title, items) =>
      items?.length ? `<h3>${title}</h3>${pills(items)}` : "";
    const starts = (chosen.triggers || [])
      .slice(0, 6)
      .map(
        (t) =>
          `<button type="button" class="tpill" data-tp="${esc(use(chosen.name, `${t} `))}">${esc(t)} →</button>`,
      )
      .join("");
    detail = `<aside class="tcard tprof-d" ${tint(chosen.name)}><div class="tprof-dh">${profileIcon(chosen.name, "pbig")}<div><h2>${esc(profileTitle(chosen.name))}</h2><small>${esc(chosen.kind || "profile")}</small></div></div><p dir="auto">${esc(chosen.description || "")}</p><div class="tqa">${tbtn("Use now", use(chosen.name), "pri")}</div>${starts ? `<h3>Start with</h3><div class="tpills">${starts}</div>` : ""}${r.length ? `<div class="tfigs"><span><b>${r.length}</b><small>runs</small></span><span><b>${ok}</b><small>done</small></span><span><b>${bad}</b><small>failed</small></span><span><b>$${costOf(chosen.name).toFixed(2)}</b><small>cost</small></span></div>` : '<small class="tdim">Not used yet.</small>'}${per.some(Boolean) ? `<h3>Runs, two weeks</h3>${barChart(per, dayLetters(days), "Runs per day")}` : ""}${part("Skills", chosen.skills)}${part("Connections", [...(chosen.connectors || []), ...(chosen.composio || []), ...(chosen.mcp || [])])}${chosen.instructions ? `<details><summary>How it works</summary><p class="tdim" dir="auto">${esc(chosen.instructions)}</p></details>` : ""}</aside>`;
  }
  return tpage(
    "Profiles",
    `${plural(list.length, "way")} Ocean can work for you. It picks one on its own from what you ask.`,
    tsearch("pq", S.pq, "Find a profile or skill"),
    `<div class="tprofiles"><div class="tprof-main">${asker}${favourites}<div class="tprof-bar"><h3 class="tsec">${kind || q ? `${shown.length} found` : "All profiles"}</h3><div class="tpills">${chips}</div></div><div class="tprof-grid">${grid || tnone("No profile matches.")}</div></div>${detail}</div>`,
  );
}

// ---- Memory ----
function memGroup(path) {
  if (path.startsWith("02-personal/")) return "About you";
  if (path.startsWith("05-knowledge/")) return "Lessons";
  if (path.startsWith("04-projects/")) return "Projects";
  return "Other";
}
function pageMemory(m) {
  const now = m.now;
  const S = tpState(m);
  const recs = m.memory || [];
  const q = (S.mq || "").toLowerCase();
  const hits = recs.filter(
    (r) => !q || `${r.title} ${r.path}`.toLowerCase().includes(q),
  );
  const tab = S.mtab || "About you";
  const groups = ["About you", "Projects", "Lessons", "Other"];
  const count = (g) => hits.filter((r) => memGroup(r.path) === g).length;
  const tabs = groups
    .filter((g) => count(g) || g === tab)
    .map(
      (g) =>
        `<button type="button" class="tpill" data-tp="mtab:${g}" aria-pressed="${g === tab}">${g} <i>${count(g)}</i></button>`,
    )
    .join("");
  const items = hits
    .filter((r) => memGroup(r.path) === tab)
    .sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated))
    .slice(0, 80)
    .map((r) =>
      trow(
        "layers",
        r.title,
        `Saved ${ago(r.updated, now)} ago · ${r.path.split("/").slice(-3, -1).join(" / ")}`,
        tbtn("Open", `mopen:${r.path}`, "line") +
          tbtn("Forget", `mforget:${r.path}`, "line"),
        S.mem?.path === r.path,
      ),
    )
    .join("");
  const rules = m.rules?.items || [];
  const review = tcard(
    "Waiting for review",
    rules.length
      ? rules
          .map((r) =>
            trow(
              "spark",
              r.text || r.rule || r.summary || r.id,
              r.why || r.source || "Learned from your decisions",
              `<button type="button" class="tbtn pri" data-act="accept" data-id="${esc(r.id)}">Keep</button><button type="button" class="tbtn" data-act="dismiss" data-id="${esc(r.id)}">Drop</button>`,
            ),
          )
          .join("")
      : tnone("Nothing new to review."),
  );
  const E = S.mem;
  let open = "";
  if (E) {
    const head = `<div class="tdh"><div><span class="tid">${esc(E.path || "New record")}</span><h2 dir="auto">${esc(E.title || "New record")}</h2></div><div class="tools">${
      E.mode === "edit"
        ? tbtn("Save", "msave", "pri") +
          tbtn("Cancel", E.path ? "medit:off" : "mclose", "line")
        : tbtn("Edit", "medit", "line") +
          tbtn("Forget", `mforget:${E.path}`, "line")
    }<button type="button" class="tbtn line" data-tp="mclose" aria-label="Close">✕</button></div></div>`;
    const confirm = S.forget
      ? `<div class="vwarn" role="alert">Forget “${esc(S.forget)}”? A copy is kept and it can be restored. ${tbtn("Forget it", "mforget:yes", "pri")}${tbtn("Keep", "mforget:no", "line")}</div>`
      : "";
    const body = E.error
      ? `<div class="vwarn" role="alert">${esc(E.error)}</div>`
      : E.mode === "edit"
        ? `${E.path ? "" : `<input class="tdname" data-tpin="memPath" value="${esc(E.newPath || "02-personal/preferences/")}" placeholder="02-personal/preferences/name.md" spellcheck="false">`}<textarea class="tdedit" data-tpin="memDraft" spellcheck="false" dir="auto">${esc(E.draft ?? E.content ?? "")}</textarea>`
        : E.content == null
          ? tnone("Loading…")
          : `<div class="vdoc read tddoc">${vaultMarkdown(vaultParts(E.content).body)}</div>`;
    open = `<aside class="tcard tmem-d">${head}${confirm}${body}</aside>`;
  }
  const confirmList =
    S.forget && !E
      ? `<div class="vwarn" role="alert">Forget “${esc(S.forget)}”? A copy is kept and it can be restored. ${tbtn("Forget it", "mforget:yes", "pri")}${tbtn("Keep", "mforget:no", "line")}</div>`
      : "";
  return tpage(
    "Memory",
    `What Ocean remembers: ${plural(recs.length, "record")}. You can change or forget any of it.`,
    tbtn("New record", "mnew", "pri"),
    `${tsearch("mq", S.mq, "Search what Ocean knows")}${S.note ? `<div class="tnote" role="status">${esc(S.note)}</div>` : ""}${confirmList}<div class="tcols tc-mem${open ? "" : " one"}"><div class="tcol">${tcard("", `<div class="tpills">${tabs}</div><div class="tlist-rows" data-k="memlist">${items || tnone(q ? "Nothing matches." : "Nothing saved here yet.")}</div>`)}${review}</div>${open ? `<div class="tcol">${open}</div>` : ""}</div>`,
  );
}

// ---- Connections: AI tools and apps ----
function pageLinks(m) {
  const now = m.now;
  const clients = m.clients || [];
  const conns = m.connectors?.connectors || [];
  const sugg = m.connectors?.suggestions || [];
  const S = tpState(m);
  const tone = (c) =>
    c.connected === "yes" && c.status === "current"
      ? ["Connected", "ok"]
      : c.connected === "yes"
        ? ["Needs repair", "warn"]
        : c.tier === "unsupported"
          ? ["Not supported", ""]
          : ["Off", ""];
  const tools = clients.length
    ? clients
        .slice()
        .sort((a, b) => (b.connected === "yes") - (a.connected === "yes"))
        .map((c) => {
          const [word, t] = tone(c);
          const last = Object.values(c.lastCall || {})[0];
          const act =
            c.connected === "yes"
              ? (t === "warn"
                  ? tbtn("Repair", `client:${c.client}:enable`, "pri")
                  : "") +
                tbtn("Test", `client:${c.client}:test`, "line") +
                tbtn("Disconnect", `client:${c.client}:disable`, "line")
              : c.tier === "unsupported"
                ? ""
                : tbtn("Connect", `client:${c.client}:enable`, "pri");
          return trow(
            "link",
            c.label || c.client,
            [
              c.file,
              last ? `last call ${ago(last, now)} ago` : "",
              c.recentCalls ? `${c.recentCalls} recent calls` : "",
            ]
              .filter(Boolean)
              .join(" · "),
            tChip(word, t) + act,
          );
        })
        .join("")
    : tnone(m.clients ? "No AI tools found on this Mac." : "Loading…");
  const apps = conns.length
    ? conns
        .map((c) =>
          trow(
            "plug",
            c.title || c.id,
            [c.risk, c.usedBy?.length ? `used by ${c.usedBy.join(", ")}` : ""]
              .filter(Boolean)
              .join(" · "),
            tChip(
              c.signedIn
                ? "Signed in"
                : c.signedIn === false
                  ? "Signed out"
                  : "Not checked",
              c.signedIn ? "ok" : "warn",
            ) + tbtn("Sign in", `link:${c.id}`, c.signedIn ? "line" : "pri"),
          ),
        )
        .join("")
    : tnone("No apps are connected.");
  const suggested = sugg.length
    ? tcard(
        "Suggested",
        sugg
          .map((s) =>
            trow(
              "spark",
              s.toolkit,
              `Asked for ${plural(s.count, "time")}${s.profiles?.length ? ` by ${s.profiles.join(", ")}` : ""}`,
              tbtn("Connect", `link:${s.toolkit}`, "pri"),
            ),
          )
          .join(""),
      )
    : "";
  return tpage(
    "Connections",
    "AI tools and apps Ocean works with.",
    tbtn("Advanced", "settings:tools", "line"),
    `${S.note ? `<div class="tnote" role="status">${esc(S.note)}</div>` : ""}<div class="tcols"><div class="tcol">${tcard("AI tools", tools)}</div><div class="tcol">${tcard("Apps", apps)}${suggested}</div></div>`,
  );
}

// ---- Skills ----
function pageSkills(m) {
  const S = tpState(m);
  const all = m.skills?.skills || [];
  const profiles = [...new Set(all.flatMap((s) => s.profiles || []))].sort();
  const pick = profiles.includes(S.sp) ? S.sp : "";
  const q = (S.sq || "").toLowerCase();
  const shown = all.filter(
    (s) =>
      (!pick || (s.profiles || []).includes(pick)) &&
      (!q || s.name.toLowerCase().includes(q)),
  );
  const word = (n) =>
    n.replace(/-/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  const cards = shown
    .map(
      (s) =>
        `<article class="tskill">${tIcon("book")}<b>${esc(word(s.name))}</b><small>${esc((s.profiles || []).map(profileTitle).join(", ") || "No profile")}</small><button type="button" class="tbtn line small" data-tp="ask:Use the ${esc(s.name)} skill to ">Use</button></article>`,
    )
    .join("");
  const pills = [""]
    .concat(profiles)
    .map(
      (p) =>
        `<button type="button" class="tpill" data-tp="sp:${esc(p)}" aria-pressed="${p === pick}">${esc(p ? profileTitle(p) : "All")}</button>`,
    )
    .join("");
  const lessons = m.skills?.lessons || [];
  return tpage(
    "Skills",
    `${plural(all.length, "skill")} Ocean can use. Each profile loads its own.`,
    tsearch("sq", S.sq, "Find a skill"),
    `<div class="tpills wrap">${pills}</div><div class="tskills">${cards || tnone(m.skills ? "No skill matches." : "Loading…")}</div>${lessons.length ? tcard("Lessons learned", lessons.map((l) => trow("spark", l.title || l.name || String(l), l.path || "")).join("")) : ""}`,
  );
}

// ---- Tools: the MCP servers Ocean runs for every AI tool ----
function pageTools(m) {
  const mcp = m.mcp || {};
  const servers = mcp.servers || [];
  const cards = servers
    .map((s) => {
      const missing = (s.values || []).filter(
        (v) => v.required && v.from === "missing",
      );
      const name = s.name.split("/").pop();
      return `<article class="ttool">${tIcon("plug")}<div class="tmid"><b>${esc(name)}</b><small>${esc([s.version && `v${s.version}`, s.runs, s.sensitive].filter(Boolean).join(" · "))}</small></div>${tChip(s.ready ? "Ready" : missing.length ? `Needs ${missing.map((v) => v.name).join(", ")}` : "Not ready", s.ready ? "ok" : "warn")}</article>`;
    })
    .join("");
  const clients = (mcp.gatewayClients || []).length;
  return tpage(
    "Tools",
    `Servers Ocean runs once and shares with ${plural(clients, "AI tool")} through its gateway.`,
    tbtn("Connections", "page:links", "line"),
    `<div class="ttools">${cards || tnone(m.mcp ? "No servers are set up." : "Loading…")}</div>`,
  );
}

function renderAppPage(m, page) {
  switch (page) {
    case "day":
      return pageDay(m);
    case "approvals":
      return pageApprovals(m);
    case "work":
      return pageWork(m);
    case "profiles":
      return pageProfiles(m);
    case "memory":
      return pageMemory(m);
    case "links":
      return pageLinks(m);
    case "skills":
      return pageSkills(m);
    case "tools":
      return pageTools(m);
    default:
      return "";
  }
}

// ---- actions ----
const tpPaint = (core, m) => core.paintNow(m, true);
const tpError = (r) =>
  r.json?.error ||
  (r.status ? `Failed (${r.status})` : "Ocean is not reachable");

async function tpOpenTask(core, m, key) {
  const S = tpState(m);
  const [project, id] = [
    key.slice(0, key.lastIndexOf("/")),
    key.slice(key.lastIndexOf("/") + 1),
  ];
  const model = core.lastModel || {};
  const task = (model.tasks || [])
    .concat(model.done || [])
    .find((x) => x.id === id && x.project === project) || { id, project };
  // Obsidian opens the note itself.
  if (!core.io.app && task.file) return core.io.openLink(task.file);
  S.task = { id, project, title: task.title, mode: "read" };
  tpPaint(core, m);
  if (!task.file) {
    S.task.error = "This task's file is not known; refresh and try again.";
    return tpPaint(core, m);
  }
  const r = await core.api(`/vault/file?path=${encodeURIComponent(task.file)}`);
  if (S.task?.id !== id) return;
  if (r.ok) S.task.file = r.json;
  else S.task.error = tpError(r);
  tpPaint(core, m);
}

async function tpMemOpen(core, m, path, mode = "read") {
  const S = tpState(m);
  const rec = (core.lastModel?.memory || []).find((r) => r.path === path);
  S.mem = { path, title: rec?.title || path, mode };
  tpPaint(core, m);
  const r = await core.api(`/memory/record?path=${encodeURIComponent(path)}`);
  if (S.mem?.path !== path) return;
  if (r.ok) {
    S.mem.content = r.json.content;
    S.mem.sha = r.json.sha256 || r.json.hash;
  } else S.mem.error = tpError(r);
  tpPaint(core, m);
}

async function pagesAct(core, m, spec) {
  const S = tpState(m);
  const at = spec.indexOf(":");
  const op = at < 0 ? spec : spec.slice(0, at);
  const arg = at < 0 ? "" : spec.slice(at + 1);
  S.note = "";
  switch (op) {
    case "page":
      return core.openPage(m, arg);
    case "ask":
      // Without an ask window (Obsidian) the sentence is copied, to paste into an assistant.
      return core.io.app ? core.io.app.ask(arg) : core.io.copy?.(arg);
    case "askhome": {
      // Obsidian's Home field: the sentence is copied, to paste into an assistant.
      const text = (S.askHome || "").trim();
      if (!text) return;
      S.askHome = "";
      await core.io.copy?.(text);
      return tpPaint(core, m);
    }
    case "settings":
      return core.io.openSettings?.(arg);
    case "why":
      S.why = arg;
      return tpPaint(core, m);
    case "pause":
    case "resume": {
      const r = await core.api(
        `/${op}`,
        "POST",
        op === "pause" ? { reason: "Paused from the app" } : {},
      );
      if (!r.ok) S.note = tpError(r);
      return core.refreshAll();
    }
    case "runs":
      S.runs = arg;
      return tpPaint(core, m);
    case "project":
      S.project = arg;
      return tpPaint(core, m);
    case "kind":
      S.kind = arg;
      return tpPaint(core, m);
    case "clearstuck": {
      if (arg) {
        S.confirmClear = arg === "ask";
        return tpPaint(core, m);
      }
      S.confirmClear = false;
      let failed = 0;
      for (const run of stuckRuns(core.lastModel || m)) {
        const r = await core.api(
          `/runs/${encodeURIComponent(run.runId)}/cancel`,
          "POST",
          {},
        );
        if (!r.ok) failed++;
      }
      if (failed) S.note = `${plural(failed, "run")} could not be cleared`;
      return core.refreshAll();
    }
    case "alldone":
      S.allDone = true;
      return tpPaint(core, m);
    case "adding":
      S.adding = arg === "on";
      tpPaint(core, m);
      if (S.adding) m.shadow.querySelector('[data-tpin="newTask"]')?.focus();
      return;
    case "addtask": {
      const title = (S.newTask || "").trim();
      if (!title) return;
      const r = await core.api("/tasks", "POST", {
        title,
        project: S.project || "ocean",
        confirmed: true,
      });
      if (!r.ok) {
        S.note = tpError(r);
        return tpPaint(core, m);
      }
      S.adding = false;
      S.newTask = "";
      core.io.refreshLocal?.();
      return core.refreshAll();
    }
    case "task":
      return tpOpenTask(core, m, arg);
    case "taskclose":
      S.task = null;
      return tpPaint(core, m);
    case "taskedit":
      if (!S.task?.file) return;
      S.task.mode = arg === "off" ? "read" : "edit";
      S.task.draft = S.task.file.content;
      return tpPaint(core, m);
    case "tasksave": {
      const T = S.task;
      if (!T?.file) return;
      const r = await core.api("/vault/file", "POST", {
        path: T.file.path,
        content: T.draft ?? T.file.content,
        expectedHash: T.file.sha256,
      });
      if (!r.ok) {
        T.error = tpError(r);
        return tpPaint(core, m);
      }
      T.file = { ...T.file, content: T.draft, sha256: r.json.sha256 };
      T.mode = "read";
      core.io.refreshLocal?.();
      return tpPaint(core, m);
    }
    case "mtab":
      S.mtab = arg;
      return tpPaint(core, m);
    case "mopen":
      return tpMemOpen(core, m, arg);
    case "mclose":
      S.mem = null;
      S.forget = null;
      return tpPaint(core, m);
    case "medit":
      if (!S.mem) return;
      S.mem.mode = arg === "off" ? "read" : "edit";
      S.mem.draft = S.mem.content;
      return tpPaint(core, m);
    case "mnew":
      S.mem = {
        path: "",
        title: "New record",
        mode: "edit",
        content: "",
        draft: "---\ntitle: \n---\n\n",
      };
      return tpPaint(core, m);
    case "msave": {
      const E = S.mem;
      if (!E) return;
      const path = E.path || (E.newPath || "").trim();
      if (!/\.md$/.test(path)) {
        E.error = "Give the record a path that ends in .md";
        return tpPaint(core, m);
      }
      const r = await core.api("/memory/record", "POST", {
        path,
        content: E.draft ?? "",
        expectedHash: E.path ? E.sha : "",
      });
      if (!r.ok) {
        E.error = tpError(r);
        return tpPaint(core, m);
      }
      core.slowAt = 0;
      S.note = "Saved.";
      await tpMemOpen(core, m, path);
      return core.loadSlow();
    }
    case "mforget": {
      if (arg === "no") {
        S.forget = null;
        return tpPaint(core, m);
      }
      if (arg !== "yes") {
        S.forget = arg;
        return tpPaint(core, m);
      }
      const path = S.forget;
      let sha = S.mem?.path === path ? S.mem.sha : null;
      if (!sha) {
        const read = await core.api(
          `/memory/record?path=${encodeURIComponent(path)}`,
        );
        sha = read.json?.sha256 || read.json?.hash;
      }
      const r = await core.api("/memory/forget", "POST", {
        path,
        expectedHash: sha || "",
        confirmed: true,
      });
      S.forget = null;
      if (!r.ok) S.note = tpError(r);
      else {
        S.note = "Forgotten. A copy is kept in the trash.";
        if (S.mem?.path === path) S.mem = null;
        core.slowAt = 0;
        core.loadSlow();
      }
      return tpPaint(core, m);
    }
    case "client": {
      const [id, what] = arg.split(":");
      const r = await core.api(
        `/clients/${encodeURIComponent(id)}/${what}`,
        "POST",
        {},
      );
      S.note = r.ok
        ? {
            enable: "Connected.",
            disable: "Disconnected.",
            test:
              r.json?.ok === false
                ? `Test failed: ${r.json?.error || ""}`
                : "The test call worked.",
          }[what]
        : tpError(r);
      core.slowAt = 0;
      core.loadSlow();
      return tpPaint(core, m);
    }
    case "link": {
      const r = await core.api(
        `/connectors/${encodeURIComponent(arg)}/link`,
        "POST",
        {},
      );
      const url = r.json?.url || r.json?.redirectUrl;
      if (url && core.io.openUrl) core.io.openUrl(url);
      S.note = r.ok
        ? url
          ? "Finish signing in in your browser."
          : r.json?.message || "Requested."
        : tpError(r);
      return tpPaint(core, m);
    }
    case "sp":
      S.sp = arg;
      return tpPaint(core, m);
  }
}

function pagesInput(core, m, e) {
  const key = e.target?.dataset?.tpin;
  if (!key) return false;
  const S = tpState(m);
  const v = e.target.value;
  if (key === "taskDraft" && S.task) S.task.draft = v;
  else if (key === "memDraft" && S.mem) S.mem.draft = v;
  else if (key === "memPath" && S.mem) S.mem.newPath = v;
  else S[key] = v;
  // Search fields filter as you type; editors keep their text without a repaint.
  if (["q", "pq", "mq", "sq", "need"].includes(key)) tpPaint(core, m);
  return true;
}

function pagesKey(core, m, e) {
  const key = e.target?.dataset?.tpin;
  if (!key) return false;
  if (e.key === "Enter" && key === "newTask") {
    e.preventDefault();
    pagesAct(core, m, "addtask");
    return true;
  }
  if (e.key === "Enter" && key === "askHome") {
    e.preventDefault();
    pagesAct(core, m, "askhome");
    return true;
  }
  if (e.key === "Escape") {
    const S = tpState(m);
    if (S.task) S.task = null;
    else if (S.mem) S.mem = null;
    tpPaint(core, m);
    return true;
  }
  if ((e.metaKey || e.ctrlKey) && e.key === "s") {
    e.preventDefault();
    if (key === "taskDraft") pagesAct(core, m, "tasksave");
    if (key === "memDraft" || key === "memPath") pagesAct(core, m, "msave");
    return true;
  }
  return false;
}
