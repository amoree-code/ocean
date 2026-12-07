// Settings > AI tools (T-349): clients, connectors and skills, read from the Ocean service. The
// app stores nothing here: every state shown is the service's answer, and a change to another
// tool's config shows what it will write before it writes.
globalThis.OceanAiTools = function createAiTools({
  invoke,
  T,
  el,
  refresh, // redraws one settings row by id
  confirms, // () => ask before changing a tool's config
}) {
  const C = globalThis.OceanAiToolsCore;
  const data = {}; // path -> reply json, or { error: true }
  const loading = new Set();
  let busy = false;
  let pending = null; // { id, action, changes, left } waiting for Apply
  let expanded = null; // client id whose extra actions show
  const notes = {}; // client id -> one line about the last action
  const undo = {}; // client id -> how to take the last change back

  async function call(path, method = "GET", body = null) {
    try {
      return await invoke("api", { path, method, body });
    } catch {
      return { ok: false, status: 0, json: null };
    }
  }

  const redraw = () => {
    for (const id of [
      "tools.clients",
      "tools.connectors",
      "tools.skills",
      "memory.records",
    ])
      refresh(id);
  };

  // Returns the cached answer, or null while it loads.
  function read(path) {
    if (data[path]) return data[path];
    if (!loading.has(path)) {
      loading.add(path);
      call(path).then((reply) => {
        loading.delete(path);
        data[path] = reply.ok && reply.json ? reply.json : { error: true };
        redraw();
      });
    }
    return null;
  }

  const forget = (...paths) => {
    for (const path of paths.length ? paths : Object.keys(data))
      delete data[path];
  };

  const button = (text, onclick, props = {}) =>
    el("button", { textContent: text, disabled: busy, onclick, ...props });
  const hint = (textContent) => el("p", { className: "hint", textContent });
  const desc = (textContent) => el("div", { className: "desc", textContent });
  const tag = (textContent, className = "dim") =>
    el("span", { className, textContent });

  // Loading and error states shared by the three pages; null when `answers` are all there.
  function waiting(...answers) {
    if (answers.some((a) => !a)) return hint(T("Loading…"));
    if (!answers.some((a) => a.error)) return null;
    return el(
      "div",
      { className: "stack" },
      hint(T("Could not reach Ocean.")),
      el(
        "div",
        { className: "btns" },
        button(T("Try again"), () => {
          forget();
          redraw();
        }),
      ),
    );
  }

  const failed = (reply) => reply.json?.error || String(reply.status);

  async function act(id, work) {
    busy = true;
    notes[id] = "";
    redraw();
    await work();
    busy = false;
    forget("/clients", `/clients/${id}`);
    redraw();
  }

  async function apply(id, action) {
    await act(id, async () => {
      const reply = await call(`/clients/${id}/${action}`, "POST", {
        confirmed: true,
      });
      pending = null;
      if (!reply.ok) {
        notes[id] = T("Could not change it: {0}", failed(reply));
        return;
      }
      const stayed = (reply.json.left || []).join(" ");
      // Whatever the service left alone is said instead of a plain "Connected".
      notes[id] =
        action === "enable"
          ? stayed || T("Connected. Restart that tool to pick it up.")
          : `${T("Disconnected.")} ${stayed}`.trim();
      undo[id] =
        action === "enable"
          ? { path: "/clients/restore", body: { batch: reply.json.batch } }
          : { path: `/clients/${id}/enable`, body: { confirmed: true } };
    });
  }

  // Asks the service what would change; without a confirmation setting it goes straight on.
  async function ask(id, action) {
    if (!confirms()) return apply(id, action);
    await act(id, async () => {
      const reply = await call(`/clients/${id}/${action}`, "POST", {});
      if (reply.status === 428) pending = { id, action, ...reply.json };
      else notes[id] = T("Could not change it: {0}", failed(reply));
    });
  }

  function preview() {
    const lines = pending.changes.map((item) =>
      el("li", { dir: "ltr", textContent: `${item.file}: ${item.change}` }),
    );
    return el(
      "div",
      { className: "preview" },
      lines.length
        ? el("ul", {}, ...lines)
        : hint(T("Nothing in its files needs to change.")),
      ...(pending.left || []).map((line) => hint(line)),
      el(
        "div",
        { className: "btns" },
        button(T("Cancel"), () => {
          pending = null;
          redraw();
        }),
        button(T("Apply"), () => apply(pending.id, pending.action), {
          className: "primary",
        }),
      ),
    );
  }

  // Test, gateway and which servers it may use.
  function more(row) {
    const id = row.client;
    const detail = read(`/clients/${id}`);
    const mcp = read("/mcp");
    const wait = waiting(detail, mcp);
    if (wait) return wait;
    const test = button(T("Test"), () =>
      act(id, async () => {
        const reply = await call(`/clients/${id}/test`, "POST", {});
        notes[id] =
          reply.ok && reply.json.ok
            ? T("Ocean answers from this client's settings.")
            : T("No answer: {0}", reply.json?.detail || failed(reply));
      }),
    );
    const gateway = button(
      row.gateway ? T("Stop using the gateway") : T("Use the gateway"),
      () =>
        act(id, async () => {
          const reply = await call(`/clients/${id}/gateway`, "POST", {
            on: !row.gateway,
          });
          notes[id] = reply.ok
            ? T("Saved. Press Repair to write it into the tool's settings.")
            : T("Could not change it: {0}", failed(reply));
        }),
    );
    const rules = mcp.servers.map((server) => {
      const select = el(
        "select",
        { disabled: busy },
        el("option", { value: "unset", textContent: T("Default") }),
        el("option", { value: "allow", textContent: T("Allow") }),
        el("option", { value: "deny", textContent: T("Deny") }),
      );
      select.value = detail.servers.allow?.includes(server.name)
        ? "allow"
        : detail.servers.deny?.includes(server.name)
          ? "deny"
          : "unset";
      select.setAttribute("aria-label", server.name);
      select.onchange = () => {
        const rule = select.value;
        act(id, async () => {
          const name = encodeURIComponent(server.name);
          const reply = await call(
            `/clients/${id}/servers/${name}/${rule}`,
            "POST",
            {},
          );
          notes[id] = reply.ok
            ? T("Saved. Restart that tool to pick it up.")
            : T("Could not change it: {0}", failed(reply));
        });
      };
      return el(
        "label",
        { className: "server" },
        el("span", { dir: "ltr", textContent: server.name }),
        select,
      );
    });
    return el(
      "div",
      { className: "preview" },
      el("div", { className: "btns" }, test, gateway),
      row.gateway && rules.length
        ? el("div", {}, desc(T("Servers it may use")), ...rules)
        : "",
    );
  }

  function lastCall(row) {
    const times = Object.values(row.lastCall || {}).sort();
    const last = times.at(-1);
    return last
      ? T(
          "{0} calls in 7 days, last {1}",
          row.recentCalls,
          new Date(last).toLocaleDateString(),
        )
      : T("No call yet");
  }

  function clientRow(row) {
    const id = row.client;
    const state = C.clientState(row);
    const supported = state !== "unsupported";
    const actions = [];
    if (state === "off")
      actions.push(button(T("Connect"), () => ask(id, "enable")));
    if (state === "repair")
      actions.push(button(T("Repair"), () => ask(id, "enable")));
    if (state === "connected" || state === "repair")
      actions.push(button(T("Disconnect"), () => ask(id, "disable")));
    if (undo[id])
      actions.push(
        button(T("Undo"), () => {
          const back = undo[id];
          act(id, async () => {
            const reply = await call(back.path, "POST", back.body);
            if (reply.ok) delete undo[id];
            notes[id] = reply.ok
              ? T("Undone.")
              : T("Could not change it: {0}", failed(reply));
          });
        }),
      );
    if (supported)
      actions.push(
        button(expanded === id ? T("Less") : T("More"), () => {
          expanded = expanded === id ? null : id;
          redraw();
        }),
      );
    const note = hint(notes[id] || "");
    note.setAttribute("aria-live", "polite");
    return el(
      "div",
      { className: "tool" },
      el(
        "div",
        { className: "pack" },
        el(
          "div",
          { className: "grow" },
          el(
            "div",
            {},
            el("b", { textContent: row.label }),
            " ",
            tag(T(C.LABELS[state]), state === "connected" ? "ok" : "dim"),
          ),
          desc(lastCall(row)),
          // The service's own notes: why it is not working. A client that is simply off has
          // nothing wrong with it.
          ...(state === "off" && row.status !== "manual" ? [] : row.notes).map(
            (line) => desc(line),
          ),
        ),
        el("div", { className: "btns" }, ...actions),
      ),
      pending?.id === id ? preview() : "",
      expanded === id ? more(row) : "",
      notes[id] ? note : "",
    );
  }

  function clients() {
    const list = read("/clients");
    return (
      waiting(list) ||
      el(
        "div",
        { className: "stack" },
        ...list.clients.map(clientRow),
        hint(T("Installing and updating tools stays in the terminal:")),
        el("code", { dir: "ltr", textContent: "ocean clients catalog" }),
        el(
          "div",
          { className: "btns" },
          button(T("Refresh"), () => {
            forget();
            redraw();
          }),
        ),
      )
    );
  }

  const item = (title, state, ...lines) =>
    el(
      "div",
      { className: "pack" },
      el(
        "div",
        { className: "grow" },
        el("div", {}, el("b", { dir: "ltr", textContent: title }), " ", state),
        ...lines.filter(Boolean).map((line) => desc(line)),
      ),
    );

  // Composio keeps the sign-in: this only opens the provider's page.
  function connect(toolkit) {
    busy = true;
    redraw();
    const path = `/connectors/${toolkit}/link`;
    call(path, "POST", { confirmed: true }).then((reply) => {
      busy = false;
      notes[`link:${toolkit}`] = reply.ok
        ? reply.json?.url
          ? T("Finish the sign-in in your browser: {0}", reply.json.url)
          : T("Finish the sign-in in your browser.")
        : T("Could not change it: {0}", failed(reply));
      redraw();
    });
  }

  // "marketing-ads asked for metaads 3×": a call that failed because the app is not connected.
  const asked = (s) =>
    el(
      "div",
      { className: "pack" },
      el(
        "div",
        { className: "grow" },
        el("b", {
          textContent: T(
            "{0} asked for {1} ({2}×). Connect it?",
            s.profiles.join(", "),
            s.toolkit,
            s.count,
          ),
        }),
        notes[`link:${s.toolkit}`] ? desc(notes[`link:${s.toolkit}`]) : "",
      ),
      el(
        "div",
        { className: "btns" },
        button(T("Connect"), () => connect(s.toolkit)),
        button(T("Check again"), () => {
          forget("/connectors");
          redraw();
        }),
      ),
    );

  function connectors() {
    const hub = read("/connectors");
    const mcp = read("/mcp");
    const wait = waiting(hub, mcp);
    if (wait) return wait;
    const gapIds = new Set(C.connectorGaps(hub.connectors).map((c) => c.id));
    const rows = [
      // A gap is shown once, first, below; the list keeps the rest.
      ...hub.connectors
        .filter((c) => !gapIds.has(c.id))
        .map((c) =>
          item(
            c.title || c.id,
            c.signedIn === true
              ? tag(T("Signed in"), "ok")
              : c.signedIn === false
                ? tag(T("Not signed in"))
                : "",
            c.signIn,
            c.risk && T("Risk: {0}", c.risk),
            c.usedBy.length ? T("Used by: {0}", c.usedBy.join(", ")) : "",
          ),
        ),
      ...mcp.servers.map((s) =>
        item(
          s.name,
          s.ready ? tag(T("Ready"), "ok") : tag(T("Not starting")),
          s.problem,
          s.gatewayClients.length
            ? T("Used by: {0}", s.gatewayClients.join(", "))
            : "",
        ),
      ),
    ];
    // Say it first when a profile uses a connector whose sign-in is missing.
    const gaps = C.connectorGaps(hub.connectors).map((c) =>
      item(
        T("{0} needs a sign-in", c.title || c.id),
        tag(T("Not signed in"), "warn"),
        T("Used by: {0}", c.usedBy.join(", ")),
        c.signIn,
      ),
    );
    return el(
      "div",
      { className: "stack" },
      ...(hub.suggestions ?? []).map(asked),
      ...gaps,
      ...(rows.length ? rows : [hint(T("No connector or server yet."))]),
    );
  }

  function review(lesson, verdict) {
    busy = true;
    redraw();
    call(`/skills/${lesson.id}/review`, "POST", { verdict }).then((reply) => {
      busy = false;
      notes.skills = reply.ok
        ? ""
        : T("Could not change it: {0}", failed(reply));
      forget("/skills");
      redraw();
    });
  }

  function skills() {
    const list = read("/skills");
    const wait = waiting(list);
    if (wait) return wait;
    const candidates = list.lessons.filter((l) => l.status === "candidate");
    return el(
      "div",
      { className: "stack" },
      ...(candidates.length
        ? candidates.map((lesson) =>
            el(
              "div",
              { className: "pack" },
              el(
                "div",
                { className: "grow" },
                el("b", { textContent: lesson.title }),
                desc(lesson.body),
              ),
              el(
                "div",
                { className: "btns" },
                button(T("Reject"), () => review(lesson, "rejected")),
                button(T("Accept"), () => review(lesson, "promoted")),
              ),
            ),
          )
        : [hint(T("Nothing waits for review."))]),
      notes.skills ? hint(notes.skills) : "",
      el(
        "details",
        {},
        el("summary", {
          textContent: T("Skills in profiles ({0})", list.skills.length),
        }),
        ...list.skills.map((skill) =>
          item(skill.name, "", skill.profiles.join(", ")),
        ),
      ),
    );
  }

  // ---- Memory (T-352): read, correct or forget what Ocean remembers ----
  const SHOWN = 40;
  // The service refuses a request body over 16 000 bytes.
  const EDIT_MAX = 14_000;
  let record = null; // { path, sha256, content, draft, forgetting }
  let find = "";
  let gone = null; // { id, path } of the last forgotten record, for Undo
  let memoryNote = "";

  const recordUrl = (path) => `/memory/record?path=${encodeURIComponent(path)}`;

  function memoryCall(path, body, done) {
    busy = true;
    memoryNote = "";
    redraw();
    call(path, "POST", body).then((reply) => {
      busy = false;
      if (reply.ok) done(reply.json);
      else memoryNote = T("Could not change it: {0}", failed(reply));
      forget("/memory");
      redraw();
    });
  }

  function openRecord(path) {
    busy = true;
    memoryNote = "";
    redraw();
    call(recordUrl(path)).then((reply) => {
      busy = false;
      record = reply.ok
        ? { ...reply.json, draft: reply.json.content, forgetting: false }
        : null;
      if (!reply.ok) memoryNote = T("Could not change it: {0}", failed(reply));
      redraw();
    });
  }

  function editor() {
    const tooLarge = new TextEncoder().encode(record.draft).length > EDIT_MAX;
    const close = () => {
      record = null;
      redraw();
    };
    return el(
      "div",
      { className: "stack" },
      el("b", { dir: "ltr", textContent: record.path }),
      el("textarea", {
        value: record.draft,
        rows: 14,
        dir: "auto",
        readOnly: tooLarge,
        oninput: (event) => {
          record.draft = event.target.value;
        },
      }),
      tooLarge ? hint(T("Too large to edit here.")) : "",
      el(
        "div",
        { className: "btns" },
        tooLarge
          ? ""
          : button(T("Save"), () =>
              memoryCall(
                "/memory/record",
                {
                  path: record.path,
                  content: record.draft,
                  expectedHash: record.sha256,
                },
                () => {
                  record = null;
                  memoryNote = T("Saved.");
                },
              ),
            ),
        button(record.forgetting ? T("Yes, forget it") : T("Forget"), () => {
          if (!record.forgetting) {
            record.forgetting = true;
            redraw();
            return;
          }
          const { path, sha256 } = record;
          memoryCall(
            "/memory/forget",
            { path, expectedHash: sha256, confirmed: true },
            (reply) => {
              gone = { id: reply.auditId, path };
              record = null;
            },
          );
        }),
        button(T("Close"), close),
      ),
    );
  }

  function memory() {
    const list = read("/memory");
    const wait = waiting(list);
    if (wait) return wait;
    const rows = el("div", { className: "stack" });
    const fill = () => {
      const needle = find.trim().toLowerCase();
      const found = list.records.filter((r) =>
        `${r.title} ${r.path}`.toLowerCase().includes(needle),
      );
      rows.replaceChildren(
        ...found.slice(0, SHOWN).map((r) =>
          el(
            "div",
            { className: "pack" },
            el(
              "div",
              { className: "grow" },
              el("b", { dir: "auto", textContent: r.title }),
              desc(r.path),
            ),
            el(
              "div",
              { className: "btns" },
              button(T("Open"), () => openRecord(r.path)),
            ),
          ),
        ),
        found.length > SHOWN
          ? hint(T("{0} more: search to narrow.", found.length - SHOWN))
          : "",
        found.length ? "" : hint(T("Nothing found.")),
      );
    };
    fill();
    return el(
      "div",
      { className: "stack" },
      gone
        ? el(
            "div",
            { className: "pack" },
            el(
              "div",
              { className: "grow" },
              desc(T("Forgotten: {0}", gone.path)),
            ),
            el(
              "div",
              { className: "btns" },
              button(T("Undo"), () =>
                memoryCall("/memory/restore", { id: gone.id }, () => {
                  gone = null;
                  memoryNote = T("Undone.");
                }),
              ),
            ),
          )
        : "",
      memoryNote ? hint(memoryNote) : "",
      record
        ? editor()
        : el("input", {
            type: "search",
            value: find,
            placeholder: T("Search memory"),
            oninput: (event) => {
              find = event.target.value;
              fill();
            },
          }),
      record ? "" : rows,
    );
  }

  return { clients, connectors, skills, memory };
};
