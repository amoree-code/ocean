// Obsidian's Home: the flat Tide design (Obsidian.png). A greeting with the ask field, four
// task tiles, what needs you beside the work done, projects beside the notes you touched last.
// Real numbers only: no data, no chart, and a line that says so. The app keeps Orbit (tide.js);
// a host with no ask window (Obsidian) gets this one.

const OH_SHIELD = '<path d="M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z"/>';
const OH_NOTE = '<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/>';
const OH_SEND = '<path d="M5 12h14M13 6l6 6-6 6"/>';
const ohIcon = (paths) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;

// "12 minutes ago", "Yesterday", "3 days ago": a note is dated by when you last touched it.
function ohWhen(at, now) {
  const minutes = Math.max(0, Math.round((now - at) / 60000));
  const today = lastDays(now, 1)[0][0];
  if (at >= today) {
    if (minutes < 1) return "Just now";
    if (minutes < 60)
      return `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
    const hours = Math.round(minutes / 60);
    return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  }
  const back = Math.ceil((today - at) / 864e5);
  return back <= 1 ? "Yesterday" : `${back} days ago`;
}

function ohNeeds(m) {
  const queue = m.queue?.items || [];
  const rules = m.rules?.items || [];
  const rows = queue.map((q) => {
    const a = q.action || {};
    const risk = OceanRisk.risks(q)[0];
    // Something that cannot be undone is read first; the rest can be approved from here.
    const button = a.reversible
      ? `<button type="button" class="tbtn pri" data-act="approve" data-id="${esc(q.actionId)}">Approve</button>`
      : `<button type="button" class="tbtn" data-page="approvals">Review</button>`;
    return `<div class="oh-row"><span class="oh-ico">${ohIcon(OH_SHIELD)}</span><span class="oh-col"><b dir="auto">${esc(a.op)} → ${esc(a.target)}</b><small dir="auto">${esc(risk || [a.profile && profileTitle(a.profile), ago(q.queuedAt, m.now)].filter(Boolean).join(" · "))}</small></span>${button}</div>`;
  });
  for (const r of rules)
    rows.push(
      `<div class="oh-row"><span class="oh-ico">${ohIcon(OH_SHIELD)}</span><span class="oh-col"><b dir="auto">${esc(r.summary || r.description || r.id)}</b><small>Rule suggestion</small></span><button type="button" class="tbtn pri" data-act="accept" data-id="${esc(r.id)}">Keep</button></div>`,
    );
  if (!m.queue)
    return `<p class="oh-note">The approval queue is not reachable.</p>`;
  return rows.join("") || `<p class="oh-note">Nothing is waiting for you.</p>`;
}

// Tasks done per day over two weeks, from the vault's own task notes.
function ohWorkDone(m) {
  const days = lastDays(m.now, 14);
  const closed = countPerDay(
    [
      ...(m.tasks || []).filter((x) => x.state === "done"),
      ...(m.done || []),
    ].map((x) => x.updatedMs),
    days,
  );
  const sum = closed.reduce((a, b) => a + b, 0);
  const chart = sum
    ? `<div class="oh-chart">${areaChart(closed, `Tasks done per day, ${sum} in 14 days`)}</div>`
    : `<p class="oh-note">No task done in the last 14 days.</p>`;
  return `<h2>Work done · 14 days</h2>${chart}`;
}

function ohProjects(m) {
  const all = [...(m.tasks || []), ...(m.done || [])];
  const by = {};
  for (const x of all) {
    by[x.project] ??= { done: 0, all: 0, open: 0 };
    by[x.project].all++;
    if (x.state === "done") by[x.project].done++;
    else if (x.state !== "cancelled") by[x.project].open++;
  }
  const rows = Object.entries(by)
    .filter(([name]) => name)
    .sort((a, b) => b[1].open - a[1].open || b[1].all - a[1].all)
    .slice(0, 4)
    .map(
      ([name, p]) =>
        `<div class="oh-proj"><span dir="auto" title="${esc(name)}">${esc(name)}</span><span class="oh-bar"><i style="width:${Math.round((p.done / p.all) * 100)}%"></i></span><small>${p.done} of ${p.all}</small></div>`,
    );
  return rows.join("") || `<p class="oh-note">No project in the vault yet.</p>`;
}

function ohRecent(m) {
  const notes = (m.recent || []).slice(0, 4);
  if (!notes.length) return `<p class="oh-note">No note yet.</p>`;
  return notes
    .map(
      (n) =>
        `<button type="button" class="oh-row oh-open" data-open="${esc(n.path)}"><span class="oh-ico">${ohIcon(OH_NOTE)}</span><span class="oh-col"><b dir="auto">${esc(n.name)}</b><small>${ohWhen(n.mtime, m.now)}</small></span></button>`,
    )
    .join("");
}

function renderObsidianHome(m, subtitle) {
  const tasks = m.tasks || [];
  const n = (...s) => tasks.filter((t) => s.includes(t.state)).length;
  const tiles = [
    [n("active"), "Active"],
    [n("in-qa"), "In QA"],
    [n("todo"), "To do"],
    [n("done") + (m.doneCount || 0), "Done"],
  ]
    .map(
      ([v, label]) =>
        `<div class="oh-tile"><b>${v}</b><small>${label}</small></div>`,
    )
    .join("");
  const hour = new Date(m.now).getHours();
  const hello =
    hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const people = profileOrder(m)
    .names.slice(0, 5)
    .map(
      (name) =>
        `<button type="button" class="oh-who" data-prof="${esc(name)}" title="${esc(profileTitle(name))}" aria-label="${esc(profileTitle(name))}">${profileIcon(name)}</button>`,
    )
    .join("");
  const state = m.tp?.askHome || "";
  const online = m.status?.service?.running;
  return `<div class="ohome" data-k="ohome">
<div class="oh-top"><span class="oh-chip">Home</span><span class="oh-chip${online ? "" : " bad"}">${online ? "Connected" : "Not connected"}</span></div>
<section class="oh-hero"><div class="oh-greet"><div><h1>${hello}</h1><p>${esc(subtitle)}</p></div><div class="oh-people">${people}</div></div>
<div class="oh-ask"><input data-tpin="askHome" value="${esc(state)}" placeholder="Ask Ocean, then paste it into your assistant" aria-label="Ask Ocean" spellcheck="false" autocomplete="off"><button type="button" class="oh-go" data-tp="askhome" aria-label="Copy the question">${ohIcon(OH_SEND)}</button></div></section>
<div class="oh-tiles">${tiles}</div>
<div class="oh-cols"><section class="oh-card"><h2>Needs you</h2>${ohNeeds(m)}${ohWorkDone(m)}</section>
<section class="oh-card"><h2>Projects</h2>${ohProjects(m)}<h2>Recent notes</h2>${ohRecent(m)}</section></div></div>`;
}
