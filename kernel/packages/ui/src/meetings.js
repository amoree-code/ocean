// The Meetings page: what `minutes` wrote (/meetings), with Record and Stop through io.meetings.
// renderMeetings is pure; the rest holds one view's state in m.meet.
const MEETINGS_SLOT = "<!--ocean-meetings-->";
const MEETINGS_POLL_MS = 2000;

const meetWhen = (iso) =>
  new Date(iso).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
const meetClock = (seconds) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

// Words said by each named speaker. A transcript with no names has nothing to compare.
function meetShares(lines) {
  const words = new Map();
  for (const l of lines)
    if (l.speaker)
      words.set(
        l.speaker,
        (words.get(l.speaker) || 0) +
          l.text.split(/\s+/).filter(Boolean).length,
      );
  return words.size > 1 ? [...words] : [];
}

function renderMeetings(v) {
  const state = v.state;
  const recording = !!state?.recording;
  const meeting = v.meeting;
  const record = recording
    ? ""
    : `<button type="button" class="vb on mrec" data-meet="record"${state?.installed && !v.busy ? "" : " disabled"}>${v.busy ? "Starting…" : "Record"}</button>`;
  const missing =
    state && !state.installed
      ? `<div class="vnone">Install minutes to record.</div>`
      : "";
  const rows = v.list
    ? v.list
        .map(
          (x) =>
            `<button type="button" class="vr mrow${meeting?.id === x.id ? " on" : ""}" data-meet="open" data-arg="${vEsc(x.id)}"><span dir="auto">${vEsc(x.title)}</span><small>${vEsc([meetWhen(x.date), x.duration].filter(Boolean).join(" · "))}</small></button>`,
        )
        .join("") || `<div class="vnone">No meetings yet.</div>`
    : `<div class="vnone">${v.listError ? vEsc(v.listError) : "Loading…"}</div>`;
  const warn = v.error
    ? `<div class="vwarn" role="alert"><span dir="auto">${vEsc(v.error)}</span></div>`
    : "";
  const bar = recording
    ? `<div class="mbar" role="status"><span class="mlive">Recording</span><span class="mtime">${state.seconds == null ? "" : meetClock(state.seconds)}</span><button type="button" class="vb" data-meet="stop"${v.busy ? " disabled" : ""}>Stop</button></div>`
    : state?.processing
      ? `<div class="mbar" role="status"><span>Writing the transcript…</span></div>`
      : "";
  const lines = meeting?.transcript ?? [];
  const main = meeting
    ? `<div class="vdoc read" data-k="meet:${vEsc(meeting.id)}"><h2 dir="auto">${vEsc(meeting.title)}</h2>${
        lines
          .map(
            (l) =>
              `<div class="mline">${l.speaker || l.time ? `<small>${vEsc([l.speaker, l.time].filter(Boolean).join(" · "))}</small>` : ""}<p dir="auto">${vEsc(l.text)}</p></div>`,
          )
          .join("") || "<p>No speech was found.</p>"
      }</div>`
    : `<div class="vdoc empty">${recording ? "The transcript appears after you stop." : "Pick a meeting."}</div>`;
  const section = (title, body) =>
    body ? `<section><h3>${title}</h3>${body}</section>` : "";
  const shares = meetShares(lines);
  const most = Math.max(1, ...shares.map(([, n]) => n));
  const side = meeting
    ? section(
        "Decisions",
        meeting.decisions.map((d) => `<p dir="auto">${vEsc(d)}</p>`).join(""),
      ) +
      section(
        "Actions",
        meeting.actions
          .map(
            (a) =>
              `<div class="mact"><span>${a.done ? "☑" : "☐"}</span><span><span dir="auto">${vEsc(a.task)}</span><small dir="auto">${vEsc([a.assignee, a.due].filter(Boolean).join(" · "))}</small></span></div>`,
          )
          .join(""),
      ) +
      section(
        "Words per speaker",
        shares
          .map(
            ([name, n]) =>
              `<div class="mshare"><span dir="auto">${vEsc(name)}</span><span>${n}</span><i style="width:${Math.round((n / most) * 100)}%"></i></div>`,
          )
          .join(""),
      )
    : "";
  return `<div class="vault meet"><div class="vlist">${record}${missing}<div class="vrows" data-k="mlist">${rows}</div></div><div class="vmain">${bar}${warn}${main}</div>${side ? `<aside class="vside">${side}</aside>` : ""}</div>`;
}

// ---- one view's state -----------------------------------------------------
const meetState = (m) => (m.meet ??= {});
const meetPaint = (core, m) => core.paintNow(m, true);

async function meetList(core, m) {
  const v = meetState(m);
  const r = await core.api("/meetings");
  if (r.ok) v.list = r.json.meetings;
  v.listError = r.ok ? null : vaultError(r);
}

async function meetOpen(core, m, id) {
  const v = meetState(m);
  v.opening = id;
  const r = await core.api(`/meetings/file?id=${encodeURIComponent(id)}`);
  // A later click wins.
  if (v.opening !== id) return;
  v.meeting = r.ok ? r.json : v.meeting;
  v.error = r.ok ? null : vaultError(r);
  return meetPaint(core, m);
}

// One look at the recorder. While it is busy it looks again; when it finishes, the list is read.
async function meetCheck(core, m) {
  const v = meetState(m);
  clearTimeout(v.timer);
  const was = v.state?.recording || v.state?.processing;
  try {
    v.state = await core.io.meetings.status();
  } catch (e) {
    v.error = String(e);
  }
  const busy = v.state?.recording || v.state?.processing;
  if (was && !busy) await meetList(core, m);
  await meetPaint(core, m);
  if (busy && m.page === "meetings" && m.host.isConnected)
    v.timer = setTimeout(() => meetCheck(core, m), MEETINGS_POLL_MS);
}

async function meetOpenPage(core, m) {
  meetState(m).error = null;
  await meetList(core, m);
  await meetCheck(core, m);
}

async function meetAct(core, m, op, arg) {
  if (op === "open") return meetOpen(core, m, arg);
  const v = meetState(m);
  if (v.busy) return;
  v.busy = true;
  v.error = null;
  await meetPaint(core, m);
  try {
    await core.io.meetings[op]();
  } catch (e) {
    v.error = String(e);
  }
  v.busy = false;
  return meetCheck(core, m);
}
