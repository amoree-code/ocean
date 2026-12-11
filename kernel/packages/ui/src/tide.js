// The app's Home: Orbit. Ocean in the middle, the day around it, twelve areas around that, and
// the chosen one opened beside. Real numbers only: no data, no chart, and a line that says so.
// The app asks for it with io.app; Obsidian keeps the panel dashboard.

const TIDE_SLOT = "<!--tide-->";

// A binding as the settings store it ("Control+Alt+KeyK") as the Mac writes it.
const keyLabel = (binding) =>
  String(binding || "")
    .split("+")
    .map(
      (k) =>
        ({ Control: "⌃", Alt: "⌥", Shift: "⇧", Command: "⌘" })[k] ??
        k.replace(/^(Key|Digit)/, ""),
    )
    .join("");

// Profiles in the order Home and the side bar show them: the last one used, then the busiest.
function profileOrder(m) {
  const names = (m.profiles || []).map((p) => p.name);
  const runs = m.runs?.runs || [];
  const known = runs.filter((r) => names.includes(r.profile));
  const last = [...known].sort(
    (a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt),
  )[0]?.profile;
  const count = (name) => known.filter((r) => r.profile === name).length;
  const rest = names
    .filter((n) => n !== last)
    .sort((a, b) => count(b) - count(a));
  return { current: last || names[0], names: last ? [last, ...rest] : rest };
}

const C = {
  ac: "var(--color-accent)",
  ok: "var(--color-status-ok)",
  warn: "var(--color-status-warn)",
  bad: "var(--color-signal-red)",
  grey: "var(--color-faint)",
};
const total = (a) => a.reduce((x, y) => x + y, 0);
const clock = (at) =>
  new Date(at).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });
const RUNNING = /run|wait|approv|pend|queue/;
const FINISHED = /done|succe|complet/;

// A plan line written "T-12 — Ship it" reads title first: ["Ship it", "T-12"].
function titleFirst(line) {
  const hit = /^([A-Z][A-Z0-9]*-\d+)\s*[—–:-]\s*(.+)$/.exec(String(line));
  return hit ? [hit[2], hit[1]] : [line, ""];
}

// ---- small drawings, 150 × 22, for the face of a planet ----
const spark = (body) =>
  `<svg class="ospark" aria-hidden="true" viewBox="0 0 150 22">${body}</svg>`;
function miniBars(values, colour) {
  const max = Math.max(...values, 0);
  if (!max) return "";
  const step = 150 / values.length;
  return spark(
    values
      .map((v, i) => {
        const h = v ? Math.max(2, (v / max) * 22) : 0;
        return `<rect x="${(i * step + 1).toFixed(1)}" y="${(22 - h).toFixed(1)}" width="${(step - 3).toFixed(1)}" height="${h.toFixed(1)}" rx="2" style="fill:${colour}" opacity="${i === values.length - 1 ? 1 : 0.55}"/>`;
      })
      .join(""),
  );
}
function miniDots(colours) {
  if (!colours.length) return "";
  const shown = colours.slice(0, 8);
  const from = 75 - (shown.length - 1) * 8;
  return spark(
    shown
      .map(
        (c, i) =>
          `<circle cx="${from + i * 16}" cy="11" r="5" style="fill:${c}"/>`,
      )
      .join(""),
  );
}
function miniSplit(parts) {
  const all = total(parts.map(([n]) => n));
  if (!all) return "";
  let x = 0;
  return spark(
    parts
      .map(([n, c]) => {
        const w = (n / all) * 150;
        const out = `<rect x="${x.toFixed(1)}" y="7" width="${Math.max(w - 2, n ? 2 : 0).toFixed(1)}" height="8" rx="4" style="fill:${c}"/>`;
        x += w;
        return out;
      })
      .join(""),
  );
}

// The cards in the owner's order. A new card lands at the end, an unknown one is dropped.
const ORBIT_IDS = [
  "need",
  "day",
  "run",
  "done",
  "tasks",
  "meet",
  "files",
  "memory",
  "profiles",
  "links",
  "spend",
  "health",
];
function orbitLayout(saved) {
  const order = [...new Set([...(saved?.order || []), ...ORBIT_IDS])].filter(
    (id) => ORBIT_IDS.includes(id),
  );
  const hidden = (saved?.hidden || []).filter((id) => ORBIT_IDS.includes(id));
  return { order, hidden, shown: order.filter((id) => !hidden.includes(id)) };
}
// One change to the layout: a step left or right, onto another card, or hidden and back.
function orbitArrange(saved, id, { by, onto, hide }) {
  const { order, hidden, shown } = orbitLayout(saved);
  if (hide !== undefined) {
    // The last card stays: an empty orbit has nothing to open.
    if (hide && shown.length < 2) return { order, hidden };
    return {
      order,
      hidden: hide ? [...hidden, id] : hidden.filter((h) => h !== id),
    };
  }
  const other =
    onto ?? shown[(shown.indexOf(id) + by + shown.length) % shown.length];
  const at = order.indexOf(other);
  const next = order.filter((x) => x !== id);
  next.splice(at, 0, id);
  return { order: next, hidden };
}

// ---- the twelve areas ----
const row = (title, sub, actions = "") =>
  `<div class="orow"><span class="ocol"><b dir="auto">${esc(title)}</b>${sub ? `<small dir="auto">${esc(sub)}</small>` : ""}</span>${actions}</div>`;
const act = (op, id, label, primary) =>
  `<button type="button" class="tbtn${primary ? " pri" : ""}" data-act="${op}" data-id="${esc(id)}">${label}</button>`;
const note = (text) => `<p class="tdim">${esc(text)}</p>`;
const perDay = (times, now, n) => countPerDay(times, lastDays(now, n));

function orbitAreas(m) {
  const now = m.now;
  // Beside the orbit a list is short; on the full screen it shows everything it has.
  const cap = (n) => (m.orbit?.full ? 100 : n);
  const today = lastDays(now, 1)[0];
  const isToday = (at) => at >= today[0] && at < today[1];
  const week = lastDays(now, 7);
  const since = week[0][0];
  const chart = (values, label, caption, format) =>
    total(values)
      ? `<div class="ochart">${barChart(
          values,
          values.map(() => ""),
          label,
          format,
        )}<small>${caption}</small></div>`
      : "";

  const queue = m.queue?.items || [];
  const rules = m.rules?.items || [];
  const runs = m.runs?.runs || [];
  const open = runs.filter((r) => RUNNING.test(r.state));
  const live = open.filter((r) => !runStuck(r, now));
  const stuck = open.length - live.length;
  const finished = runs.filter((r) => FINISHED.test(r.state));
  const finishedAt = finished.map((r) => Date.parse(r.updatedAt));
  const sched = (m.schedule || []).filter((s) => s.enabled);
  const plan = (m.day?.morning || []).flatMap((s) =>
    s.items.map((item) => [item, sentence(s.title)]),
  );
  const planned = total((m.day?.morning || []).map((s) => s.total));
  const actions = m.actions?.items || [];
  const tasks = m.tasks || [];
  const state = (...s) => tasks.filter((t) => s.includes(t.state));
  const meetings = m.meetingList || [];
  const records = m.memory || [];
  const changed = records.map((r) => Date.parse(r.updated));
  const profiles = m.profiles || [];
  const used = profiles
    .map((p) => [
      p.name,
      runs.filter(
        (r) => r.profile === p.name && Date.parse(r.startedAt) >= since,
      ).length,
    ])
    .sort((a, b) => b[1] - a[1]);
  const usedAll = total(used.map(([, n]) => n));
  const clients = m.clients || [];
  const connected = clients.filter((c) => c.connected === "yes");
  const broken = connected.filter((c) => c.status !== "current");
  const days = m.cost?.days || [];
  const costWeek = total(days.slice(-7).map((d) => d.cost));
  const byClient = m.cost?.byClient || [];
  const counts = m.health?.report?.counts;
  const findings = m.health?.report?.findings || [];
  const levels = (m.activity?.levels || []).slice(-14);

  return [
    {
      id: "need",
      name: "Needs you",
      page: "approvals",
      value: m.queue ? queue.length : "–",
      sub: !m.queue
        ? "queue not reachable"
        : queue.length
          ? "approvals waiting"
          : "nothing waiting",
      colour: queue.length ? C.warn : C.ok,
      mini: miniDots(queue.map(() => C.warn)),
      figures: [
        [queue.length, "waiting"],
        [queue.length ? ago(queue[0].queuedAt, now) : "–", "first in line"],
        [rules.length, "rules to review"],
      ],
      body:
        queue
          .map((q) => {
            const a = q.action || {};
            return `<div class="oask"><b dir="auto">${esc(a.op)} → ${esc(a.target)}</b><small>${esc([OceanRisk.risks(q)[0], a.profile && profileTitle(a.profile), ago(q.queuedAt, now)].filter(Boolean).join(" · "))}</small><span class="trow">${act("approve", q.actionId, "Approve", true)}${act("reject", q.actionId, "Reject")}<button type="button" class="tbtn line" data-page="approvals">Why?</button></span></div>`;
          })
          .join("") +
          rules
            .map((r) =>
              row(
                r.summary || r.description || r.id,
                "Rule suggestion",
                `${act("accept", r.id, "Keep")}${act("dismiss", r.id, "Drop")}`,
              ),
            )
            .join("") || note("Nothing is waiting for you."),
    },
    {
      id: "day",
      name: "Today",
      page: "day",
      value: planned,
      sub: planned ? "in this morning's plan" : "no plan written",
      colour: C.ac,
      mini: miniDots(plan.map(() => C.ac)),
      figures: [
        [planned, "planned"],
        [
          sched.filter((s) => isToday(Date.parse(s.nextRunAt))).length,
          "scheduled",
        ],
        [finishedAt.filter(isToday).length, "runs done"],
      ],
      body:
        plan
          .slice(0, cap(8))
          .map(([item, section]) => {
            const [title, id] = titleFirst(item);
            return row(title, id ? `${id} · ${section}` : section);
          })
          .join("") || note("Nothing written for today yet."),
    },
    {
      id: "run",
      name: "Running",
      page: "work",
      value: m.runs ? live.length : "–",
      sub: stuck
        ? `${stuck} look stuck`
        : live.length
          ? "right now"
          : "nothing running",
      colour: stuck ? C.warn : C.ac,
      mini: miniBars(
        perDay(
          runs.map((r) => Date.parse(r.startedAt)),
          now,
          7,
        ),
        C.ac,
      ),
      figures: [
        [live.length, "running"],
        [
          runs.filter((r) => Date.parse(r.startedAt) >= since).length,
          "started this week",
        ],
        [sched.length, "scheduled"],
      ],
      body:
        chart(
          perDay(
            runs.map((r) => Date.parse(r.startedAt)),
            now,
            14,
          ),
          "Runs started per day",
          "Runs started, last 14 days",
        ) +
          open
            .map((r) =>
              row(runName(r), `${r.state} · ${ago(r.startedAt, now)}`),
            )
            .join("") +
          sched
            .map((s) =>
              row(
                s.id,
                `Next ${new Date(s.nextRunAt).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })}`,
              ),
            )
            .join("") || note("Nothing is running or scheduled."),
    },
    {
      id: "done",
      name: "Done for you",
      page: "approvals",
      value: finishedAt.filter(isToday).length,
      sub: "runs finished today",
      colour: C.ok,
      mini: miniBars(perDay(finishedAt, now, 7), C.ok),
      figures: [
        [finishedAt.filter(isToday).length, "today"],
        [finishedAt.filter((at) => at >= since).length, "this week"],
        [
          actions.filter((a) => a.undo?.state === "available").length,
          "can be undone",
        ],
      ],
      body:
        chart(
          perDay(finishedAt, now, 14),
          "Runs finished per day",
          "Runs finished, last 14 days",
        ) +
          actions
            .slice(0, cap(5))
            .map((a) =>
              row(
                `${a.action?.op || ""} ${a.action?.target || ""}`.trim(),
                a.failed ? "Failed" : "Done",
                a.undo?.state === "available"
                  ? act("undo", a.actionId, "Undo")
                  : "",
              ),
            )
            .join("") +
          finished
            .slice(0, cap(5))
            .map((r) => row(runName(r), `${ago(r.updatedAt, now)} ago`))
            .join("") || note("Nothing finished yet."),
    },
    {
      id: "tasks",
      name: "Tasks",
      page: "work",
      value: state("active").length,
      sub: `active · ${state("in-qa").length} in QA`,
      colour: C.ac,
      mini: miniSplit([
        [state("active").length, C.ac],
        [state("in-qa").length, C.ok],
        [state("todo").length, C.warn],
        [state("paused", "blocked").length, C.bad],
      ]),
      figures: [
        [state("active").length, "active"],
        [state("in-qa").length, "in QA"],
        [state("todo").length, "to do"],
      ],
      body:
        chart(
          perDay(
            state("done").map((t) => t.updatedMs),
            now,
            14,
          ),
          "Tasks done per day",
          "Tasks done, last 14 days",
        ) +
          [...state("active"), ...state("in-qa")]
            .slice(0, cap(8))
            .map((t) =>
              row(
                t.title,
                `${t.id} · ${t.state === "active" ? "active" : "in QA"} · ${t.project}`,
              ),
            )
            .join("") || note("No active task."),
    },
    {
      id: "meet",
      name: "Meetings",
      page: "meetings",
      value: m.meetingList ? meetings.length : "…",
      sub: !m.meetingList
        ? "loading"
        : meetings.length
          ? "recorded"
          : "none recorded",
      colour: C.ac,
      mini: miniBars(
        perDay(
          meetings.map((x) => Date.parse(x.date)),
          now,
          14,
        ),
        C.ac,
      ),
      figures: [
        [meetings.length, "recorded"],
        [
          meetings.filter((x) => Date.parse(x.date) >= since).length,
          "this week",
        ],
        [meetings[0]?.duration || "–", "latest length"],
      ],
      body:
        meetings
          .slice(0, cap(6))
          .map((x) =>
            row(
              x.title,
              [
                new Date(x.date).toLocaleDateString("en-GB", {
                  day: "numeric",
                  month: "short",
                }),
                x.duration,
              ]
                .filter(Boolean)
                .join(" · "),
            ),
          )
          .join("") || note("No meeting recorded yet."),
    },
    {
      id: "files",
      name: "Files",
      page: "files",
      value: m.activity?.today ?? 0,
      sub: "notes touched today",
      colour: C.ac,
      mini: miniBars(levels, C.ac),
      figures: [
        [m.activity?.today ?? 0, "today"],
        [(m.activity?.total ?? 0).toLocaleString("en-GB"), "this year"],
        [m.activity?.streak ?? 0, "day streak"],
      ],
      body:
        chart(
          levels,
          "Note activity",
          "Note activity, last 14 days",
          () => "",
        ) || note("No note activity yet."),
    },
    {
      id: "memory",
      name: "Memory",
      page: "memory",
      value: m.memory ? records.length : "…",
      sub: rules.length ? `${rules.length} to review` : "records kept",
      colour: rules.length ? C.warn : C.ac,
      mini: miniBars(perDay(changed, now, 14), C.ac),
      figures: [
        [records.length, "records"],
        [changed.filter((at) => at >= since).length, "changed this week"],
        [rules.length, "to review"],
      ],
      body:
        chart(
          perDay(changed, now, 14),
          "Records changed per day",
          "Records changed, last 14 days",
        ) +
          [...records]
            .sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated))
            .slice(0, cap(6))
            .map((r) => row(r.title, r.updated.slice(0, 10)))
            .join("") || note(m.memory ? "No record yet." : "Loading memory…"),
    },
    {
      id: "profiles",
      name: "Profiles",
      page: "profiles",
      value: profiles.length,
      sub: usedAll
        ? `${profileTitle(used[0][0])} leads`
        : "none used this week",
      colour: C.ac,
      mini: miniSplit(
        used.filter(([, n]) => n).map(([name, n]) => [n, profileLook(name)[1]]),
      ),
      figures: [
        [profiles.length, "profiles"],
        [used.filter(([, n]) => n).length, "used this week"],
        [
          usedAll ? `${Math.round((used[0][1] / usedAll) * 100)}%` : "–",
          "the busiest",
        ],
      ],
      body:
        used
          .slice(0, cap(8))
          .map(
            ([name, n]) =>
              `<button type="button" class="orow opick" data-prof="${esc(name)}">${profileIcon(name, "sm")}<span class="ocol"><b>${esc(profileTitle(name))}</b><small>${n} runs this week</small></span></button>`,
          )
          .join("") || note("No profile found."),
    },
    {
      id: "links",
      name: "Connections",
      page: "",
      value: m.clients ? connected.length : "…",
      sub: broken.length ? `${broken.length} need a fix` : "AI tools connected",
      colour: broken.length ? C.bad : C.ok,
      mini: miniDots([
        ...broken.map(() => C.bad),
        ...connected.filter((c) => c.status === "current").map(() => C.ok),
      ]),
      figures: [
        [connected.length, "connected"],
        [broken.length, "need a fix"],
        [total(connected.map((c) => c.recentCalls || 0)), "recent calls"],
      ],
      body:
        [
          ...broken,
          ...connected
            .filter((c) => c.status === "current")
            .sort((a, b) => (b.recentCalls || 0) - (a.recentCalls || 0)),
        ]
          .slice(0, cap(8))
          .map((c) =>
            row(
              c.label,
              c.status === "current"
                ? `${c.recentCalls || 0} recent calls`
                : c.status,
              `<button type="button" class="tbtn" data-lo="connections">${c.status === "current" ? "Manage" : "Fix"}</button>`,
            ),
          )
          .join("") ||
        note(m.clients ? "No AI tool is connected." : "Loading connections…"),
    },
    {
      id: "spend",
      name: "Spend",
      page: "",
      value: m.cost ? money(costWeek) : "…",
      sub: m.cap ? `of ${money(m.cap * 7)} this week` : "this week",
      colour: C.ok,
      mini: miniBars(
        days.slice(-7).map((d) => d.cost),
        C.ok,
      ),
      figures: [
        [money(days.at(-1)?.cost ?? 0), "today"],
        [money(costWeek), "this week"],
        [m.cap ? money(m.cap) : "–", "daily limit"],
      ],
      body:
        chart(
          days.map((d) => d.cost),
          "Spend per day",
          "Spend, last 14 days",
          money,
        ) +
          byClient
            .map((x) => row(x.key, `${money(x.cost)} in 7 days`))
            .join("") ||
        note(
          m.costPending ? "Loading cost report…" : "Cost report unavailable.",
        ),
    },
    {
      id: "health",
      name: "Health",
      page: "",
      value: counts ? (counts.fail ? counts.fail : "OK") : "…",
      sub: counts
        ? counts.fail
          ? "checks failed"
          : `${counts.warn} warnings`
        : "checking",
      colour: counts?.fail ? C.bad : counts?.warn ? C.warn : C.ok,
      mini: miniSplit(
        counts
          ? [
              [counts.fail, C.bad],
              [counts.warn, C.warn],
              [counts.info, C.grey],
            ]
          : [],
      ),
      figures: [
        [counts?.fail ?? "–", "failed"],
        [counts?.warn ?? "–", "warnings"],
        [m.apiMs != null ? `${m.apiMs} ms` : "–", "local service"],
      ],
      body:
        findings
          .slice(0, cap(6))
          .map((f) => row(f.message, f.severity || f.level || ""))
          .join("") ||
        note(counts ? "Nothing to report." : "The health check is running."),
    },
  ];
}

// ---- the day, 06:00 to 22:00, around the centre ----
const MID = { x: 500, y: 440 };
const DIAL = 232;
const turn = (hours) =>
  ((-75 + (330 * (Math.min(22, Math.max(6, hours)) - 6)) / 16) * Math.PI) / 180;
const onDial = (hours, r = DIAL) => [
  MID.x + r * Math.cos(turn(hours)),
  MID.y + r * Math.sin(turn(hours)),
];
const hourOf = (at) => {
  const d = new Date(at);
  return d.getHours() + d.getMinutes() / 60;
};
function dialArc(from, to) {
  const [x1, y1] = onDial(from);
  const [x2, y2] = onDial(to);
  const large = ((to - from) * 330) / 16 > 180 ? 1 : 0;
  return `M${x1.toFixed(1)} ${y1.toFixed(1)}A${DIAL} ${DIAL} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}
function dayDial(m) {
  const today = lastDays(m.now, 1)[0];
  const isToday = (at) => at >= today[0] && at < today[1];
  const mark = (at, title, done) => {
    const [x, y] = onDial(hourOf(at));
    return `<circle class="odot${done ? " done" : ""}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="7"><title>${clock(at)} · ${esc(title)}</title></circle>`;
  };
  const past = (m.runs?.runs || [])
    .filter((r) => FINISHED.test(r.state) && isToday(Date.parse(r.updatedAt)))
    .slice(0, 12)
    .map((r) => mark(Date.parse(r.updatedAt), runName(r), true));
  const next = (m.schedule || [])
    .filter((s) => s.enabled && isToday(Date.parse(s.nextRunAt)))
    .map((s) => mark(Date.parse(s.nextRunAt), s.id, false));
  const now = hourOf(m.now);
  const [nx, ny] = onDial(now);
  const hours = [6, 9, 12, 15, 18, 21]
    .map((h) => {
      const [x, y] = onDial(h, DIAL - 24);
      return `<text x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}">${String(h).padStart(2, "0")}:00</text>`;
    })
    .join("");
  return `<path class="otrack" d="${dialArc(6, 22)}"/>${now > 6 ? `<path class="opast" d="${dialArc(6, Math.min(22, now))}"/>` : ""}${past.join("")}${next.join("")}<circle class="onow" cx="${nx.toFixed(1)}" cy="${ny.toFixed(1)}" r="10"><title>Now ${clock(m.now)}</title></circle>${hours}`;
}

// Calm water when nothing waits, rough water when something does.
function oceanBall(waiting) {
  const k = waiting > 1 ? 17 : waiting === 1 ? 9 : 3;
  const wave = (y, a) =>
    `M0 ${y}C17 ${y - a} 33 ${y - a} 50 ${y}S83 ${y + a} 100 ${y}V100H0Z`;
  return `<span class="oball${waiting ? " rough" : ""}" aria-hidden="true"><svg viewBox="0 0 100 100"><path class="w1" d="${wave(50, k)}"/><path class="w2" d="${wave(63, -k)}"/><path class="w3" d="${wave(77, k * 0.7)}"/></svg></span>`;
}

function renderTide(m, subtitle) {
  const all = orbitAreas(m);
  const layout = orbitLayout(m.home);
  const byId = (id) => all.find((a) => a.id === id);
  const areas = layout.shown.map(byId);
  const arranging = Boolean(m.orbit?.arrange);
  const full = Boolean(m.orbit?.full);
  // Nothing chosen yet: what waits for you, else the first card in your order.
  const urgent =
    (m.queue?.items?.length || m.rules?.items?.length) &&
    areas.find((a) => a.id === "need");
  const open =
    areas.find((a) => a.id === m.orbit?.open) ||
    urgent ||
    areas.find((a) => a.id !== "need") ||
    areas[0];
  const waiting = m.queue?.items?.length || 0;
  const next = (m.schedule || [])
    .filter((s) => s.enabled && Date.parse(s.nextRunAt) > m.now)
    .sort((a, b) => Date.parse(a.nextRunAt) - Date.parse(b.nextRunAt))[0];
  const headline = !m.queue
    ? "Ocean is not reachable."
    : waiting
      ? subtitle
      : "The water is calm.";
  const line = next
    ? `Next: ${next.id} at ${clock(next.nextRunAt)}.`
    : "Nothing else is scheduled.";

  let spoke = "";
  const planets = areas
    .map((a, i) => {
      const angle = -Math.PI / 2 + (i * 2 * Math.PI) / areas.length;
      const x = MID.x + 402 * Math.cos(angle);
      const y = MID.y + 376 * Math.sin(angle);
      const on = a === open;
      if (on && !arranging)
        spoke = `<path class="ospoke" d="M${(MID.x + DIAL * Math.cos(angle)).toFixed(0)} ${(MID.y + DIAL * Math.sin(angle)).toFixed(0)}L${x.toFixed(0)} ${y.toFixed(0)}"/>`;
      const at = `style="left:${((x - 94) / 10).toFixed(2)}%;top:${(((y - 54) / 880) * 100).toFixed(2)}%"`;
      const face = `<span class="phead"><b style="color:${a.colour}">${esc(String(a.value))}</b><span>${a.name}</span></span>`;
      if (arranging)
        return `<div class="planet moving" data-card="${a.id}" ${at}>${face}<span class="ptools"><button type="button" data-orbit="move:${a.id}:-1" aria-label="Move ${a.name} back">‹</button><button type="button" data-orbit="hide:${a.id}" aria-label="Hide ${a.name}">Hide</button><button type="button" data-orbit="move:${a.id}:1" aria-label="Move ${a.name} forward">›</button></span></div>`;
      return `<button type="button" class="planet" data-orbit="open:${a.id}" aria-pressed="${on}" ${at}>${face}${a.mini || '<span class="ospark"></span>'}<small>${esc(a.sub)}</small></button>`;
    })
    .join("");

  const days = lastDays(m.now, 14);
  const perday = countPerDay(
    (m.runs?.runs || [])
      .filter((r) => FINISHED.test(r.state))
      .map((r) => Date.parse(r.updatedAt)),
    days,
  );
  const most = Math.max(...perday, 1);
  const chosen = m.orbit?.day ?? 13;
  const dayName = (at, i) =>
    i === 13
      ? "Today"
      : new Date(at).toLocaleDateString("en-GB", { weekday: "short" });
  const strip = days
    .map(
      ([at], i) =>
        `<button type="button" data-orbit="day:${i}" aria-pressed="${i === chosen}" aria-label="${dayName(at, i)}, ${perday[i]} runs finished"><i style="height:${perday[i] ? Math.max(4, Math.round((perday[i] / most) * 34)) : 1}px"></i>${dayName(at, i)}</button>`,
    )
    .join("");
  const dayLine = `${dayName(days[chosen][0], chosen)}: ${perday[chosen]} runs finished${chosen === 13 ? " so far" : ""}`;

  const figures = open.figures
    .map(
      ([v, label], i) =>
        `<span><b${i ? "" : ` style="color:${open.colour}"`}>${esc(String(v))}</b><small>${label}</small></span>`,
    )
    .join("");
  const more = open.page
    ? `<button type="button" class="tbtn line" data-page="${open.page}">Open ${PAGES[open.page].label}</button>`
    : open.id === "links"
      ? `<button type="button" class="tbtn line" data-lo="connections">Open Connections</button>`
      : "";

  const { askKeys, talkKeys } = m.app;
  const talk = talkKeys ? `Hold ${talkKeys} to talk` : "Talk to Ocean";
  const ask = `<div class="task"><button type="button" class="tfield" data-lo="ask">Ask Ocean to do anything</button>${askKeys ? `<span class="tkbd">${esc(askKeys)}</span>` : ""}<button type="button" class="tbtn pri" data-lo="ask" title="${esc(talk)}">Hey Ocean</button></div>`;

  const head = `<div class="ohead"><h2>${open.name}</h2><button type="button" class="tbtn line" data-orbit="full:${full ? "off" : "on"}">${full ? "Close" : "Full screen"}</button></div>`;
  const panel = `<aside class="opanel" data-k="opanel-${open.id}${full ? "-full" : ""}">${head}<div class="ofigs">${figures}</div><div class="obody">${open.body}</div>${more}</aside>`;
  if (full) {
    const tabs = areas
      .map(
        (a) =>
          `<button type="button" class="tbtn" data-orbit="open:${a.id}" aria-pressed="${a === open}">${a.name}</button>`,
      )
      .join("");
    return `<div class="orbit full"><nav class="otabs" aria-label="Areas">${tabs}</nav>${panel}</div>`;
  }

  const tools = arranging
    ? `<span class="tdim">Drag a card onto another, or use its arrows. The top one is first.</span>${layout.hidden.map((id) => `<button type="button" class="tbtn" data-orbit="show:${id}">+ ${byId(id).name}</button>`).join("")}<button type="button" class="tbtn line" data-orbit="reset">Reset</button><button type="button" class="tbtn pri" data-orbit="arrange:off">Done</button>`
    : `<button type="button" class="tbtn line" data-orbit="arrange:on">Arrange</button>`;
  const stage = `<div class="owrap"><div class="ostage"><svg class="osky" viewBox="0 0 1000 880" role="img" aria-label="Your day from 06:00 to 22:00">${spoke}${dayDial(m)}</svg><div class="ocentre">${oceanBall(waiting)}<h1>${esc(headline)}</h1><p>${esc(line)}</p></div>${planets}</div></div>`;
  const tide = `<section class="otide"><div class="otitle"><h2>Two weeks</h2><small class="tdim">${dayLine}</small></div><div class="odays">${strip}</div></section>`;
  return `<div class="orbit"><div class="omain" data-k="omain"><div class="otools">${tools}</div>${stage}${ask}${tide}</div>${panel}</div>`;
}
