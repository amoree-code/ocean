// The Files page: the owner's vault. Listing, opening, creating and saving notes through the
// local API (/vault). renderVault is pure; the rest holds one view's state in m.vault.
const VAULT_SLOT = "<!--ocean-vault-->";
// Where Obsidian puts a new note, used when the vault's top folder is open.
const VAULT_DRAFTS = "02-personal/notes/drafts";

const vEsc = (text) =>
  String(text ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[c],
  );

// The `---` block at the top: shown as properties, not as text.
function vaultParts(content) {
  const found = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(content);
  if (!found) return { fields: [], body: content };
  const fields = found[1]
    .split(/\r?\n/)
    .map((line) => /^([A-Za-z_][\w-]*):\s*(.+)$/.exec(line))
    .filter(Boolean)
    .map((x) => [x[1], x[2].replace(/^["']|["']$/g, "")]);
  return { fields, body: content.slice(found[0].length) };
}

// Read mode: headings, lists, tasks, quotes, code and emphasis. Everything is escaped first, and
// no link leaves the page.
function vaultMarkdown(body) {
  const inline = (text) =>
    vEsc(text)
      .split(/(`[^`]+`)/)
      .map((part) =>
        part.startsWith("`") && part.length > 1
          ? `<code>${part.slice(1, -1)}</code>`
          : part
              .replace(
                /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g,
                (_, to, as) => `<span class="vl">${as || to}</span>`,
              )
              .replace(/\[([^\]]+)\]\(([^)]*)\)/g, '<span class="vl">$1</span>')
              .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
              .replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>"),
      )
      .join("");
  const out = [];
  let code = null;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      if (code) out.push(`<pre dir="ltr">${vEsc(code.join("\n"))}</pre>`);
      code = code ? null : [];
      continue;
    }
    if (code) {
      code.push(line);
      continue;
    }
    if (!line.trim() || /^<!--.*-->$/.test(line.trim())) continue;
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const item = /^(\s*)(?:[-*+]|(\d+)\.)\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(
      line,
    );
    const quote = /^>\s?(.*)$/.exec(line);
    if (heading) {
      const level = Math.min(4, heading[1].length + 1);
      out.push(`<h${level} dir="auto">${inline(heading[2])}</h${level}>`);
    } else if (item) {
      const [, pad, number, task, text] = item;
      const mark = task
        ? task === " "
          ? "☐"
          : "☑"
        : number
          ? `${number}.`
          : "•";
      out.push(
        `<div class="vli" dir="auto" style="--d:${Math.floor(pad.length / 2)}"><span>${mark}</span><span>${inline(text)}</span></div>`,
      );
    } else if (quote)
      out.push(`<blockquote dir="auto">${inline(quote[1])}</blockquote>`);
    else if (/^(-{3,}|\*{3,})$/.test(line.trim())) out.push("<hr>");
    else out.push(`<p dir="auto">${inline(line)}</p>`);
  }
  if (code) out.push(`<pre dir="ltr">${vEsc(code.join("\n"))}</pre>`);
  return out.join("");
}

const vaultDirty = (v) => !!v.file && v.draft !== v.file.content;

function renderVault(v) {
  const dir = v.dir || "";
  const file = v.file;
  const join = (name) => (dir ? `${dir}/${name}` : name);
  const svg = (d) =>
    `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const MARK = {
    back: svg('<path d="M10 3.5 5.5 8l4.5 4.5"/>'),
    dir: svg(
      '<path d="M2 4.5a1 1 0 0 1 1-1h3.2l1.5 1.5H13a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/>',
    ),
    doc: svg('<path d="M4 2h5l3 3v9H4z"/><path d="M9 2v3h3M6 8.5h4M6 11h3"/>'),
  };
  const row = (op, arg, mark, name, on) =>
    `<button type="button" class="vr${on ? " on" : ""}" data-vault="${op}" data-arg="${vEsc(arg)}" title="${vEsc(arg)}"><span class="vm ${mark}">${MARK[mark]}</span><span dir="auto">${vEsc(name)}</span></button>`;
  const q = (v.q || "").toLowerCase();
  const hit = (name) => !q || name.toLowerCase().includes(q);
  const list = v.list
    ? [
        dir
          ? row("dir", dir.split("/").slice(0, -1).join("/"), "back", "Back")
          : "",
        ...v.list.folders
          .filter(hit)
          .map((name) => row("dir", join(name), "dir", name)),
        ...v.list.files
          .filter(hit)
          .map((name) =>
            row(
              "open",
              join(name),
              "doc",
              name.replace(/\.md$/i, ""),
              file?.path === join(name),
            ),
          ),
      ].join("") ||
      `<div class="vnone">${q ? "Nothing here matches." : "This folder has no notes."}</div>`
    : `<div class="vnone">${v.listError ? vEsc(v.listError) : "Loading…"}</div>`;
  const naming =
    v.naming === undefined
      ? ""
      : `<div class="vnew"><input class="vname" value="${vEsc(v.naming)}" spellcheck="false" dir="ltr" aria-label="Path of the new note"><button type="button" class="vb on" data-vault="create">Create</button><button type="button" class="vb" data-vault="unname">Cancel</button></div>`;
  const dirty = vaultDirty(v);
  const state = v.busy ? "Saving…" : dirty ? "Not saved" : "Saved";
  const button = (op, label, on) =>
    `<button type="button" class="vb${on ? " on" : ""}" data-vault="${op}"${on === undefined ? "" : ` aria-pressed="${!!on}"`}>${label}</button>`;
  const warn = v.error
    ? `<div class="vwarn" role="alert"><span>${vEsc(v.error)}</span>${dirty ? button("discard", "Discard my changes") : ""}</div>`
    : "";
  const edit = v.mode === "edit";
  const renaming =
    file && v.renaming !== undefined
      ? `<div class="vnew"><input class="vrename" value="${vEsc(v.renaming)}" spellcheck="false" dir="ltr" aria-label="New path of the note"><button type="button" class="vb on" data-vault="move">Rename</button><button type="button" class="vb" data-vault="unrename">Cancel</button></div>`
      : "";
  const deleting =
    file && v.deleting
      ? `<div class="vwarn" role="alert"><span>Delete ${vEsc(file.path)}? A copy is kept in the trash.</span><button type="button" class="vb on" data-vault="delete">Delete</button><button type="button" class="vb" data-vault="undelete">Keep</button></div>`
      : "";
  const ask = file
    ? `<div class="vask"><button type="button" class="vaskf" data-tp="ask:About ${vEsc(file.path)}: ">Ask Ocean about this note</button></div>`
    : "";
  const main = file
    ? `<div class="vhead"><span class="vpath" dir="ltr">${vEsc(file.path)}</span><span class="vstate${dirty ? " dirty" : ""}" role="status">${state}</span>${dirty ? button("save", "Save") : ""}${button("edit", "Edit", edit)}${button("read", "Read", !edit)}${dirty ? "" : button("rename", "Rename") + button("askdelete", "Delete")}</div>${renaming}${deleting}${warn}
${
  edit
    ? `<textarea class="vdoc" data-k="vedit:${vEsc(file.path)}" dir="auto" spellcheck="false" aria-label="${vEsc(file.path)}">\n${vEsc(v.draft)}</textarea>`
    : `<div class="vdoc read" data-k="vread:${vEsc(file.path)}">${vaultMarkdown(vaultParts(v.draft).body)}</div>`
}`
    : `${warn}<div class="vdoc empty">Pick a note, or make a new one.</div>`;
  const tail = ask;
  const props = file
    ? [
        ...vaultParts(v.draft).fields.slice(0, 8),
        ["updated on disk", new Date(file.updated).toLocaleString("en-GB")],
      ]
    : [];
  const links = v.links?.links ?? [];
  const side = file
    ? `<aside class="vside"><section><h3>Properties</h3>${props.map(([k, x]) => `<div class="vprop"><span>${vEsc(k)}</span><span dir="auto">${vEsc(x)}</span></div>`).join("")}</section>
<section><h3>Linked from</h3>${
        !v.links
          ? `<div class="vnone">Looking…</div>`
          : links.length
            ? links
                .map(
                  (l) =>
                    `<button type="button" class="vr vlink" data-vault="open" data-arg="${vEsc(l.path)}" title="${vEsc(l.path)}"><span dir="auto">${vEsc(l.path.split("/").pop().replace(/\.md$/i, ""))}</span><small>${l.mentions} mention${l.mentions === 1 ? "" : "s"}</small></button>`,
                )
                .join("")
            : `<div class="vnone">No note links here.</div>`
      }</section></aside>`
    : "";
  return `<div class="vault"><div class="vlist"><div class="vtop"><b dir="ltr">${vEsc(dir || "Ocean vault")}</b><button type="button" class="vb on" data-vault="new">New file</button></div><input type="search" class="vfind" value="${vEsc(v.q || "")}" placeholder="Find in this folder" spellcheck="false" aria-label="Find in this folder">${naming}<div class="vrows" data-k="vlist:${vEsc(dir)}">${list}</div></div><div class="vmain">${main}${tail}</div>${side}</div>`;
}

// ---- one view's state -----------------------------------------------------
const vaultState = (m) => (m.vault ??= { dir: "", mode: "read", draft: "" });
const vaultError = (r) =>
  r.json?.error ||
  (r.status ? `Request failed (${r.status})` : "Ocean is not reachable.");
const vaultGet = (core, route, key, value) =>
  core.api(`${route}?${key}=${encodeURIComponent(value)}`);
const vaultPaint = (core, m) => core.paintNow(m, true);

async function vaultList(core, m, dir) {
  const v = vaultState(m);
  v.dir = dir;
  const r = await vaultGet(core, "/vault", "dir", dir);
  if (v.dir !== dir) return;
  v.list = r.ok ? r.json : null;
  v.listError = r.ok ? null : vaultError(r);
}

async function vaultOpenPage(core, m) {
  await vaultList(core, m, vaultState(m).dir);
  await vaultPaint(core, m);
}

async function vaultOpen(core, m, path, mode = "read") {
  const v = vaultState(m);
  v.renaming = undefined;
  v.deleting = false;
  v.opening = path;
  const r = await vaultGet(core, "/vault/file", "path", path);
  // A later click wins.
  if (v.opening !== path) return;
  // Text typed while this was loading stays.
  if (path !== v.file?.path && vaultDirty(v)) return;
  if (!r.ok) {
    v.error = vaultError(r);
    return vaultPaint(core, m);
  }
  Object.assign(v, {
    file: r.json,
    draft: r.json.content,
    mode,
    error: null,
    links: null,
  });
  await vaultPaint(core, m);
  const links = await vaultGet(core, "/vault/links", "path", path);
  if (v.file?.path !== path) return;
  v.links = links.ok ? links.json : { links: [] };
  await vaultPaint(core, m);
}

async function vaultSave(core, m) {
  const v = vaultState(m);
  if (v.busy || !vaultDirty(v)) return;
  const { path, sha256 } = v.file;
  const content = v.draft;
  v.busy = true;
  await vaultPaint(core, m);
  const r = await core.api("/vault/file", "POST", {
    path,
    content,
    expectedHash: sha256,
  });
  v.busy = false;
  // Discarded or reloaded while saving: the newer state stays.
  if (v.file.path !== path) return vaultPaint(core, m);
  if (r.ok) {
    v.file = {
      path,
      content,
      sha256: r.json.sha256,
      updated: new Date().toISOString(),
    };
    v.error = null;
  } else v.error = `Not saved: ${vaultError(r)}`;
  await vaultPaint(core, m);
}

async function vaultCreate(core, m) {
  const v = vaultState(m);
  let path = (v.naming || "").trim().replace(/^\/+/, "");
  const name = path.split("/").pop().replace(/\.md$/i, "");
  if (!name) {
    v.error = "Type a name for the note.";
    return vaultPaint(core, m);
  }
  if (!/\.md$/i.test(path)) path += ".md";
  const r = await core.api("/vault/file", "POST", {
    path,
    content: `# ${name}\n\n`,
    expectedHash: "",
  });
  if (!r.ok) {
    v.error = `Not created: ${vaultError(r)}`;
    return vaultPaint(core, m);
  }
  v.naming = undefined;
  await vaultList(core, m, path.split("/").slice(0, -1).join("/"));
  return vaultOpen(core, m, path, "edit");
}

// Rename and delete keep a copy in the trash on the service side.
async function vaultMove(core, m) {
  const v = vaultState(m);
  let to = (v.renaming || "").trim().replace(/^\/+/, "");
  if (!to || !v.file) return;
  if (!/\.md$/i.test(to)) to += ".md";
  if (to === v.file.path) {
    v.renaming = undefined;
    return vaultPaint(core, m);
  }
  const r = await core.api("/vault/move", "POST", {
    path: v.file.path,
    to,
    expectedHash: v.file.sha256,
  });
  if (!r.ok) {
    v.error = `Not renamed: ${vaultError(r)}`;
    return vaultPaint(core, m);
  }
  v.renaming = undefined;
  await vaultList(core, m, to.split("/").slice(0, -1).join("/"));
  return vaultOpen(core, m, to);
}

async function vaultDelete(core, m) {
  const v = vaultState(m);
  if (!v.file) return;
  const r = await core.api("/vault/delete", "POST", {
    path: v.file.path,
    expectedHash: v.file.sha256,
  });
  v.deleting = false;
  if (!r.ok) {
    v.error = `Not deleted: ${vaultError(r)}`;
    return vaultPaint(core, m);
  }
  v.file = null;
  v.draft = "";
  v.links = null;
  await vaultList(core, m, v.dir || "");
  return vaultPaint(core, m);
}

function vaultAct(core, m, op, arg) {
  const v = vaultState(m);
  // Unsaved text is never dropped by opening something else.
  if ((op === "open" || op === "new") && vaultDirty(v)) {
    if (op === "open" && arg === v.file.path) return;
    v.error = "Save this note first, or discard your changes.";
    return vaultPaint(core, m);
  }
  if (op === "dir")
    return vaultList(core, m, arg).then(() => vaultPaint(core, m));
  if (op === "open") return vaultOpen(core, m, arg);
  if (op === "save") return vaultSave(core, m);
  if (op === "create") return vaultCreate(core, m);
  if (op === "move") return vaultMove(core, m);
  if (op === "delete") return vaultDelete(core, m);
  if (op === "rename") v.renaming = v.file?.path;
  if (op === "unrename") v.renaming = undefined;
  if (op === "askdelete") v.deleting = true;
  if (op === "undelete") v.deleting = false;
  if (op === "discard") return vaultOpen(core, m, v.file.path, v.mode);
  if (op === "edit" || op === "read") v.mode = op;
  if (op === "new") v.naming = `${v.dir || VAULT_DRAFTS}/`;
  if (op === "unname") v.naming = undefined;
  return vaultPaint(core, m).then(() => {
    if (op === "new") {
      const input = m.shadow.querySelector("input.vname");
      input?.focus();
      input?.setSelectionRange(input.value.length, input.value.length);
    }
  });
}

// Typing only updates the state and the status line: a repaint would move the caret.
function vaultInput(core, m, e) {
  const t = e.target;
  if (t.matches?.("input.vname")) vaultState(m).naming = t.value;
  if (t.matches?.("input.vrename")) vaultState(m).renaming = t.value;
  if (t.matches?.("input.vfind")) {
    vaultState(m).q = t.value;
    return vaultPaint(core, m);
  }
  if (!t.matches?.("textarea.vdoc")) return;
  const v = vaultState(m);
  const was = vaultDirty(v);
  v.draft = t.value;
  // The first change adds the Save button.
  if (was !== vaultDirty(v)) vaultPaint(core, m);
}

function vaultKey(core, m, e) {
  if (m.page !== "files") return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    return vaultSave(core, m);
  }
  if (e.key === "Enter" && e.target.matches?.("input.vname")) {
    e.preventDefault();
    return vaultCreate(core, m);
  }
  if (e.key === "Enter" && e.target.matches?.("input.vrename")) {
    e.preventDefault();
    return vaultMove(core, m);
  }
}
