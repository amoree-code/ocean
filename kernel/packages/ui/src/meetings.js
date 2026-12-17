// The Meetings page: what `minutes` wrote (/meetings), with Record and Stop through io.meetings,
// rename and delete through the API, and an action item made into a task in one click.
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

// One steady colour per speaker, from the name.
const MEET_HUES = [212, 152, 32, 280, 350, 190, 60];
function meetHue(name) {
  let h = 0;
  for (const c of String(name)) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return MEET_HUES[h % MEET_HUES.length];
}
const meetFace = (name) =>
  `<span class="mface" style="--h:${meetHue(name)}" aria-hidden="true">${vEsc([...String(name).trim()][0]?.toUpperCase() || "?")}</span>`;
const MEET_WAVE = `<span class="mwave" aria-hidden="true">${Array.from({ length: 24 }, (_, i) => `<i style="--i:${i}"></i>`).join("")}</span>`;

function meetHead(v, meeting) {
  if (v.renaming)
    return `<div class="mhead"><input class="mtitle" data-meetin="title" value="${vEsc(v.title ?? meeting.title)}" maxlength="200" spellcheck="false" aria-label="Meeting title"><button type="button" class="vb on" data-meet="rename"${v.busy ? " disabled" : ""}>Save</button><button type="button" class="vb" data-meet="unrename">Cancel</button></div>`;
  const when = [meetWhen(meeting.date), meeting.duration]
    .filter(Boolean)
    .join(" · ");
  const tools = v.deleting
    ? `<span class="mwarn">Delete this meeting?</span><button type="button" class="vb warn" data-meet="delete"${v.busy ? " disabled" : ""}>Delete</button><button type="button" class="vb" data-meet="undelete">Keep</button>`
    : `<button type="button" class="vb" data-tp="ask:About the meeting ${vEsc(meeting.title)}: ">Ask</button><button type="button" class="vb" data-meet="askrename">Rename</button><button type="button" class="vb" data-meet="askdelete">Delete</button>`;
  return `<div class="mhead"><div><h2 dir="auto">${vEsc(meeting.title)}</h2>${when ? `<small>${vEsc(when)}</small>` : ""}</div><div class="mtools">${tools}</div></div>`;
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
    ? `<div class="mbar" role="status"><span class="mlive">Recording</span>${MEET_WAVE}<span class="mtime">${state.seconds == null ? "" : meetClock(state.seconds)}</span><button type="button" class="vb" data-meet="stop"${v.busy ? " disabled" : ""}>Stop</button></div>`
    : state?.processing
      ? `<div class="mbar" role="status"><span>Writing the transcript…</span></div>`
      : "";
  const lines = meeting?.transcript ?? [];
  const main = meeting
    ? `<div class="vdoc read" data-k="meet:${vEsc(meeting.id)}">${meetHead(v, meeting)}${
        lines
          .map(
            (l) =>
              `<div class="mline${l.speaker ? " who" : ""}">${l.speaker ? meetFace(l.speaker) : ""}<div>${l.speaker || l.time ? `<small>${vEsc([l.speaker, l.time].filter(Boolean).join(" · "))}</small>` : ""}<p dir="auto">${vEsc(l.text)}</p></div></div>`,
          )
          .join("") || "<p>No speech was found.</p>"
      }</div>`
    : `<div class="vdoc empty">${recording ? "The transcript appears after you stop." : "Pick a meeting."}</div>`;
  const section = (title, body) =>
    body ? `<section><h3>${title}</h3>${body}</section>` : "";
  const shares = meetShares(lines);
  const most = Math.max(1, ...shares.map(([, n]) => n));
  const total = Math.max(
    1,
    shares.reduce((sum, [, n]) => sum + n, 0),
  );
  const side = meeting
    ? section(
        "Decisions",
        meeting.decisions.map((d) => `<p dir="auto">${vEsc(d)}</p>`).join(""),
      ) +
      section(
        "Actions",
        meeting.actions
          .map(
            (a, i) =>
              `<div class="mact"><span>${a.done ? "☑" : "☐"}</span><span><span dir="auto">${vEsc(a.task)}</span><small dir="auto">${vEsc([a.assignee, a.due].filter(Boolean).join(" · "))}</small></span>${
                v.added?.[i]
                  ? `<span class="madded">Task ${vEsc(v.added[i])}</span>`
                  : a.done
                    ? ""
                    : `<button type="button" class="vb mtask" data-meet="task" data-arg="${i}"${v.busy ? " disabled" : ""}>Add task</button>`
              }</div>`,
          )
          .join(""),
      ) +
      section(
        "Talk time",
        shares
          .map(
            ([name, n]) =>
              `<div class="mshare" style="--h:${meetHue(name)}">${meetFace(name)}<span dir="auto">${vEsc(name)}</span><span>${Math.round((n / total) * 100)}%</span><i style="width:${Math.round((n / most) * 100)}%"></i></div>`,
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

// Rename, delete and Add task go through the API; Record and Stop through io.meetings.
async function meetChange(core, m, op, arg) {
  const v = meetState(m);
  const meeting = v.meeting;
  if (!meeting) return;
  v.busy = true;
  v.error = null;
  await meetPaint(core, m);
  let r;
  if (op === "rename") {
    const title = (v.title ?? "").trim();
    r =
      title && title !== meeting.title
        ? await core.api("/meetings/rename", "POST", { id: meeting.id, title })
        : { ok: true, json: { title: meeting.title } };
    if (r.ok) {
      meeting.title = r.json.title;
      v.renaming = false;
      await meetList(core, m);
    }
  } else if (op === "delete") {
    r = await core.api("/meetings/delete", "POST", { id: meeting.id });
    if (r.ok) {
      v.meeting = null;
      v.deleting = false;
      await meetList(core, m);
    }
  } else if (op === "task") {
    const item = meeting.actions[Number(arg)];
    const title = item?.task?.trim().slice(0, 200);
    r = title
      ? await core.api("/tasks", "POST", {
          title,
          project: "ocean",
          confirmed: true,
        })
      : { ok: false, status: 400, json: { error: "no action" } };
    if (r.ok) {
      v.added ??= {};
      v.added[arg] = r.json?.id || "added";
    }
  }
  if (r && !r.ok) v.error = vaultError(r);
  v.busy = false;
  return meetPaint(core, m);
}

// Typing in the title box.
function meetInput(core, m, e) {
  if (e.target.dataset?.meetin !== "title") return false;
  meetState(m).title = e.target.value;
  return true;
}
function meetKey(core, m, e) {
  if (e.target.dataset?.meetin !== "title") return false;
  if (e.key === "Enter") meetChange(core, m, "rename");
  else if (e.key === "Escape") {
    meetState(m).renaming = false;
    meetPaint(core, m);
  } else return false;
  e.preventDefault();
  e.stopPropagation();
  return true;
}

async function meetAct(core, m, op, arg) {
  if (op === "open") {
    Object.assign(meetState(m), {
      renaming: false,
      deleting: false,
      added: {},
    });
    return meetOpen(core, m, arg);
  }
  const v = meetState(m);
  const flags = {
    askrename: ["renaming", true],
    unrename: ["renaming", false],
    askdelete: ["deleting", true],
    undelete: ["deleting", false],
  };
  if (flags[op]) {
    const [key, on] = flags[op];
    v[key] = on;
    if (op === "askrename") v.title = v.meeting?.title;
    await meetPaint(core, m);
    if (on && key === "renaming")
      m.shadow.querySelector("[data-meetin]")?.focus();
    return;
  }
  if (v.busy) return;
  if (op === "rename" || op === "delete" || op === "task")
    return meetChange(core, m, op, arg);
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
