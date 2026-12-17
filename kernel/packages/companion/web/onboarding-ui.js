// First-run flow screens. The pure parts (steps, presets, resume rules) are in onboarding-core.js;
// every choice is stored the moment it is made through the settings UI, so closing the window at
// any point resumes at the same step. Nothing here talks to the network except step 6, which
// asks the Ocean service about AI tools through the app's `api` command.
(() => {
  const S = globalThis.OceanSettings;
  const O = globalThis.OceanOnboarding;

  const el = (tag, props = {}, ...kids) => {
    const node = Object.assign(document.createElement(tag), props);
    for (const kid of kids.flat())
      if (kid != null && kid !== false) node.append(kid);
    return node;
  };

  // Which step shows a setting again, for the "Change" links in the closing summary.
  const STEP_OF = {
    "general.language": 0,
    "onboarding.preset": 0,
    "appearance.theme": 2,
    "appearance.textSize": 2,
    "presence.mode": 3,
    "presence.look": 3,
    "presence.hideInFullscreen": 3,
    "approvals.card": 7,
    "approvals.banner": 7,
    "approvals.quiet": 7,
    "approvals.confirm": 7,
    "general.startOnLogin": 7,
    "voice.speak": 7,
    "voice.listen": 7,
  };

  globalThis.OceanOnboardingUI = function createOnboardingUI({
    invoke,
    ui,
    log,
  }) {
    const T = (...args) => ui.T(...args);
    let root = null;
    let step = 0;
    let isOpen = false;
    let probe = null; // null: not run, {loading:true}, or the connection_probe reply
    let login = null; // null: unknown, or {on: bool}
    let presetThisRun = null; // a preset picked in this run: its system values apply at step 7
    let loginError = "";
    const value = (id) => S.settingValue(ui.values, id);

    // ---------- small builders ----------
    function choice(key, title, info, selected, onPick, badge) {
      const b = el(
        "button",
        { type: "button", className: `ob-choice${selected ? " on" : ""}` },
        el("b", { textContent: title }),
        badge ? el("em", { textContent: badge }) : null,
        info ? el("span", { textContent: info }) : null,
      );
      b.dataset.key = key;
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(selected));
      b.onclick = async () => {
        await onPick();
        render();
      };
      return b;
    }
    function group(label, ...kids) {
      const g = el(
        "div",
        { className: "ob-group", role: "radiogroup" },
        ...kids,
      );
      g.setAttribute("aria-label", label);
      return g;
    }
    // One setting as a card group, from the registry options (so labels stay single-sourced).
    function optionCards(id, columns) {
      const def = S.byId[id];
      const g = group(
        T(def.label),
        ...def.options.map((o) =>
          choice(
            `${id}=${o.value}`,
            T(o.label),
            "",
            value(id) === o.value,
            () => ui.setValue(id, o.value),
          ),
        ),
      );
      if (columns) g.style.setProperty("--cols", columns);
      return g;
    }
    function field(id) {
      const def = S.byId[id];
      return el(
        "div",
        { className: "ob-field" },
        el("span", { className: "ob-flabel", textContent: T(def.label) }),
        ui.control(def),
      );
    }
    const heading = (text, lead) => [
      el("h2", { className: "ob-title", tabIndex: -1, textContent: text }),
      lead ? el("p", { className: "ob-lead", textContent: lead }) : null,
    ];

    // ---------- steps ----------
    function stepWelcome() {
      const langDef = S.byId["general.language"];
      return [
        el(
          "div",
          { className: "ob-hero" },
          el("span", { className: "ob-orb" }),
        ),
        ...heading(
          T("Meet Ocean"),
          T(
            "Your assistant. It runs on your Mac and keeps your work in your own files.",
          ),
        ),
        el("h3", { textContent: T("Language") }),
        group(
          T("Language"),
          ...langDef.options.map((o) =>
            choice(
              `lang=${o.value}`,
              o.label,
              "",
              value("general.language") === o.value,
              () => ui.setValue("general.language", o.value),
            ),
          ),
        ),
        el("h3", { textContent: T("Start from a preset") }),
        group(
          T("Start from a preset"),
          ...O.PRESETS.map((p) =>
            choice(
              `preset=${p.id}`,
              T(p.name),
              T(p.info),
              value("onboarding.preset") === p.id,
              async () => {
                presetThisRun = p.id;
                await ui.setMany({ ...p.values, "onboarding.preset": p.id });
              },
              p.suggested ? T("Suggested") : null,
            ),
          ),
        ),
        el("p", {
          className: "ob-hint",
          textContent: T(
            "A preset only fills the switches. You see and change each one in the next steps.",
          ),
        }),
        el("p", {
          className: "ob-hint",
          textContent: T(
            "A few quick choices, about a minute. Every step can be skipped and all of it stays editable in Settings.",
          ),
        }),
      ];
    }

    function stepConnection() {
      const out = [
        ...heading(
          T("Ocean connection"),
          T("The dashboard reads from the Ocean service running on this Mac."),
        ),
      ];
      let tone = "wait";
      let text = T("Checking the Ocean service…");
      if (probe && !probe.loading) {
        if (!probe.apiJson) {
          tone = "bad";
          text = T(
            "Ocean is not set up on this Mac yet. Start the service once in a terminal, then check again.",
          );
        } else if (!probe.token) {
          tone = "bad";
          text = T(
            "No Ocean API token in the keychain yet. Start the service once, then check again.",
          );
        } else if (!probe.reachable) {
          tone = "warn";
          text = T(
            "The service is not answering on port {0}. Start it, then check again.",
            probe.port,
          );
        } else {
          tone = "ok";
          text = T("Connected to the Ocean service on port {0}.", probe.port);
        }
      }
      const status = el("div", {
        className: `ob-status ${tone}`,
        role: "status",
        textContent: text,
      });
      out.push(status);
      if (probe && !probe.loading && tone !== "ok") {
        out.push(
          el("p", { className: "ob-hint", textContent: T("Start it with:") }),
          el("code", { className: "ob-code", textContent: "ocean service" }),
        );
      }
      const again = el("button", {
        type: "button",
        textContent: T("Check again"),
      });
      again.dataset.key = "probe";
      again.onclick = () => runProbe();
      out.push(
        el("div", { className: "ob-actions" }, again),
        el("p", {
          className: "ob-hint",
          textContent: T(
            "You can continue without it. The dashboard keeps retrying in the background.",
          ),
        }),
      );
      return out;
    }

    function stepLook() {
      return [
        ...heading(T("Look"), T("Pick a theme. It applies right away.")),
        optionCards("appearance.theme", 4),
        field("appearance.textSize"),
        el("p", {
          className: "ob-hint",
          textContent: T(
            "Fonts, custom colours and motion are in Settings > Appearance.",
          ),
        }),
      ];
    }

    function stepEye() {
      const out = [
        ...heading(
          T("How Ocean appears"),
          T("Ocean stays hidden until you call it by hotkey or by name."),
        ),
        optionCards("presence.look", 3),
      ];
      if (value("presence.mode") !== "off")
        out.push(field("presence.hideInFullscreen"));
      return out;
    }

    async function refreshLogin() {
      try {
        login = { on: await invoke("autostart_state") };
      } catch (error) {
        login = null;
        log(`autostart_state failed: ${error}`);
      }
      if (isOpen && O.resolveStep(step) === 7) render();
    }

    function loginRow() {
      const def = S.byId["general.startOnLogin"];
      const box = el("input", {
        type: "checkbox",
        className: "switch",
        checked: value(def.id),
      });
      box.setAttribute("role", "switch");
      box.setAttribute("aria-label", T(def.label));
      box.dataset.key = "login";
      box.onchange = async () => {
        loginError = "";
        try {
          await ui.setValue(def.id, box.checked);
        } catch (error) {
          loginError = String(error);
        }
        await refreshLogin();
      };
      let readback = T("Checking macOS…");
      if (login) {
        const wanted = value(def.id);
        readback = login.on
          ? T("macOS login item: on")
          : T("macOS login item: off");
        if (login.on !== wanted)
          readback = `${readback}. ${T("This does not match your choice: macOS did not accept the change.")}`;
      }
      return [
        el(
          "div",
          { className: "ob-field" },
          el("span", { className: "ob-flabel", textContent: T(def.label) }),
          box,
        ),
        el("p", {
          className: `ob-readback${login && login.on !== value(def.id) ? " bad" : ""}`,
          role: "status",
          textContent: readback,
        }),
        loginError
          ? el("p", {
              className: "ob-readback bad",
              textContent: T(
                "Could not change the login item: {0}",
                loginError,
              ),
            })
          : null,
      ];
    }

    // ---------- step 6: AI tools ----------
    // The clients Ocean can connect, all unticked. Ticking one shows what would change in its
    // files (a read: GET /clients/:id), Connect writes them once with `confirmed`, and each
    // result has Undo. Nothing is connected unless the user ticks it and presses Connect.
    const AT = globalThis.OceanAiToolsCore;
    let tools = null; // null: not loaded; {loading}; {rows}; {error}
    const ticked = new Set();
    const previews = {}; // client id -> { changes, left } from the service, or { error }
    const results = {}; // client id -> { text, ok, batch, undone }
    const labels = {}; // client id -> its name, kept after it leaves the list
    let connecting = false;

    async function callApi(path, method = "GET", body = null) {
      try {
        return await invoke("api", { path, method, body });
      } catch {
        return { ok: false, status: 0, json: null };
      }
    }

    async function loadTools() {
      tools = { loading: true };
      render();
      const reply = await callApi("/clients");
      for (const row of reply.json?.clients ?? [])
        labels[row.client] = row.label;
      tools =
        reply.ok && reply.json?.clients
          ? { rows: AT.connectable(reply.json.clients) }
          : { error: true };
      if (isOpen && O.resolveStep(step) === 6) render();
    }

    async function toggleTick(id) {
      if (ticked.has(id)) {
        ticked.delete(id);
        return render();
      }
      ticked.add(id);
      render();
      if (!previews[id]) {
        const reply = await callApi(`/clients/${id}`);
        previews[id] =
          reply.ok && reply.json?.enable ? reply.json.enable : { error: true };
        if (isOpen && O.resolveStep(step) === 6) render();
      }
    }

    async function connectTicked() {
      connecting = true;
      render();
      const ids = [...ticked];
      for (const [at, id] of ids.entries()) {
        const done = AT.outcome(
          await callApi(`/clients/${id}/enable`, "POST", { confirmed: true }),
        );
        if (done.retry) {
          // The service limits changes per minute: the rest were not tried, so they stay ticked.
          for (const rest of ids.slice(at)) results[rest] = { retry: true };
          break;
        }
        ticked.delete(id);
        results[id] = done.ok
          ? {
              ok: true,
              batch: done.batch,
              text:
                done.left.join(" ") ||
                T("Connected. Restart that tool to pick it up."),
            }
          : { ok: false, text: T("Could not change it: {0}", done.error) };
      }
      connecting = false;
      loadTools();
    }

    async function undoClient(id) {
      connecting = true;
      render();
      const done = AT.outcome(
        await callApi("/clients/restore", "POST", { batch: results[id].batch }),
      );
      results[id] = done.ok
        ? { ok: true, undone: true, text: T("Undone.") }
        : {
            ok: false,
            text: T("Could not change it: {0}", done.error || ""),
          };
      connecting = false;
      loadTools();
    }

    function toolRow(row) {
      const id = row.client;
      const on = ticked.has(id);
      const box = el("input", {
        type: "checkbox",
        checked: on,
        disabled: connecting,
        id: `ob-tool-${id}`,
      });
      box.dataset.key = `tool-${id}`;
      box.onchange = () => toggleTick(id);
      const state = AT.clientState(row);
      const preview = previews[id];
      return el(
        "div",
        { className: "ob-tool" },
        el(
          "label",
          { htmlFor: `ob-tool-${id}` },
          box,
          el("b", { textContent: row.label }),
          el("span", {
            className: "ob-state",
            textContent: T(AT.LABELS[state]),
          }),
        ),
        on && !preview
          ? el("p", { className: "ob-hint", textContent: T("Loading…") })
          : null,
        on && preview?.error
          ? el("p", {
              className: "ob-hint",
              textContent: T("Could not reach Ocean."),
            })
          : null,
        on && preview?.changes
          ? el(
              "ul",
              { className: "ob-changes" },
              preview.changes.length
                ? preview.changes.map((item) =>
                    el("li", {
                      dir: "ltr",
                      textContent: `${item.file}: ${item.change}`,
                    }),
                  )
                : el("li", {
                    textContent: T("Nothing in its files needs to change."),
                  }),
              (preview.left || []).map((line) =>
                el("li", { textContent: line }),
              ),
            )
          : null,
      );
    }

    function resultRow(id) {
      const r = results[id];
      const label = labels[id] || id;
      const undo =
        r.ok && !r.undone && r.batch
          ? el("button", {
              type: "button",
              textContent: T("Undo"),
              disabled: connecting,
              onclick: () => undoClient(id),
            })
          : null;
      return el(
        "div",
        { className: `ob-status ${r.ok ? "ok" : r.retry ? "warn" : "bad"}` },
        el("b", { className: "ob-name", textContent: label }),
        el("span", {
          textContent: r.retry
            ? T(
                "Too many changes at once. Wait a minute, then connect the rest.",
              )
            : r.text,
        }),
        undo,
      );
    }

    function stepTools() {
      const out = [
        ...heading(
          T("AI tools"),
          T(
            "Connect Ocean to the AI tools you use. Nothing is ticked: pick the ones you want, or skip this step.",
          ),
        ),
      ];
      if (!tools || tools.loading) {
        out.push(el("p", { className: "ob-hint", textContent: T("Loading…") }));
        return out;
      }
      if (tools.error) {
        const again = el("button", {
          type: "button",
          textContent: T("Try again"),
        });
        again.onclick = () => loadTools();
        out.push(
          el("p", {
            className: "ob-hint",
            textContent: T("Could not reach Ocean."),
          }),
          el("div", { className: "ob-actions" }, again),
        );
        return out;
      }
      for (const id of Object.keys(results)) out.push(resultRow(id));
      if (!tools.rows.length)
        out.push(
          el("p", {
            className: "ob-hint",
            textContent: T("Nothing to connect here."),
          }),
        );
      for (const row of tools.rows)
        if (!results[row.client]?.ok) out.push(toolRow(row));
      if (tools.rows.length) {
        const go = el("button", {
          type: "button",
          className: "primary",
          textContent: T("Connect ticked"),
          disabled: connecting || !ticked.size,
        });
        go.dataset.key = "connect";
        go.onclick = () => connectTicked();
        out.push(el("div", { className: "ob-actions" }, go));
      }
      return out;
    }

    function stepApprovals() {
      const out = [
        ...heading(
          T("Approvals and login"),
          T(
            "How Ocean asks you before an agent acts, and whether it starts with your Mac.",
          ),
        ),
        field("approvals.card"),
        field("approvals.banner"),
        field("approvals.quiet"),
      ];
      if (value("approvals.quiet")) {
        out.push(field("approvals.quietFrom"), field("approvals.quietTo"));
      }
      out.push(
        field("approvals.confirm"),
        el("h3", { textContent: T("Startup") }),
        ...loginRow(),
      );
      return out;
    }

    function stepDone() {
      const rows = O.summary(ui.values).map((line) => {
        const target = STEP_OF[line.id];
        const change = el("button", {
          type: "button",
          className: "link",
          textContent: T("Change"),
        });
        change.onclick = () => go(target);
        return el(
          "div",
          { className: "ob-sum" },
          el("span", { className: "ob-sum-label", textContent: T(line.label) }),
          el("span", { className: "ob-sum-value", textContent: T(line.value) }),
          line.pending
            ? el("em", { className: "ob-badge", textContent: T("Upcoming") })
            : el("span"),
          target === undefined ? el("span") : change,
        );
      });
      return [
        ...heading(
          T("All set"),
          T(
            "This is what you chose. Run setup again any time from Settings > General.",
          ),
        ),
        el("div", { className: "ob-summary" }, rows),
        el("p", {
          className: "ob-hint",
          textContent: T(
            "Upcoming means it is saved and starts working in a later update.",
          ),
        }),
      ];
    }

    const BODY = {
      0: stepWelcome,
      1: stepConnection,
      2: stepLook,
      3: stepEye,
      6: stepTools,
      7: stepApprovals,
      8: stepDone,
    };

    // ---------- shell ----------
    function render() {
      if (!root) return;
      const keep = document.activeElement?.closest?.("#onboarding")
        ? document.activeElement.dataset?.key
        : null;
      const at = O.resolveStep(step);
      const list = O.shown();
      const index = list.findIndex((s) => s.id === at);
      root.dir = ui.dir();
      root.lang = ui.lang;
      root.setAttribute("aria-label", T("Setup"));

      const dots = el(
        "ol",
        {
          className: "ob-dots",
          "aria-label": T("Step {0} of {1}", index + 1, list.length),
        },
        list.map((_s, i) =>
          el("li", { className: i === index ? "on" : i < index ? "done" : "" }),
        ),
      );
      const skipAll = el("button", {
        type: "button",
        className: "link",
        textContent: T("Skip setup"),
      });
      skipAll.onclick = () => finish();
      const head = el(
        "header",
        {},
        el("span", { className: "ob-fill" }),
        O.isLast(at) ? el("span") : skipAll,
      );

      const back = el("button", {
        type: "button",
        textContent: T("Back"),
        hidden: O.isFirst(at),
      });
      back.onclick = () => go(O.prevStep(at));
      const skip = el("button", {
        type: "button",
        className: "link",
        textContent: T("Skip this step"),
      });
      skip.hidden = O.isLast(at);
      skip.onclick = () => go(O.nextStep(at));
      const next = el("button", {
        type: "button",
        className: "primary",
        textContent: O.isLast(at)
          ? T("Open Ocean")
          : O.isFirst(at)
            ? T("Get started")
            : T("Continue"),
      });
      next.dataset.key = "next";
      next.onclick = () => (O.isLast(at) ? finish() : go(O.nextStep(at)));
      const settings = el("button", {
        type: "button",
        textContent: T("Open Settings"),
        hidden: !O.isLast(at),
      });
      settings.onclick = async () => {
        await finish();
        ui.openSettings("general");
      };

      const main = el("main", { className: "ob-main" }, BODY[at]());
      root.replaceChildren(
        el(
          "div",
          { className: "ob-frame" },
          head,
          main,
          el(
            "footer",
            {},
            back,
            skip,
            el("span", { className: "ob-fill" }),
            settings,
            next,
          ),
          dots,
        ),
      );
      const target =
        keep && root.querySelector(`[data-key="${CSS.escape(keep)}"]`);
      if (target) target.focus();
      else if (root.dataset.step !== String(at))
        root.querySelector(".ob-title")?.focus();
      root.dataset.step = String(at);
      ui.paint();
    }

    async function runProbe() {
      probe = { loading: true };
      render();
      try {
        probe = await invoke("connection_probe");
      } catch (error) {
        probe = { apiJson: false, token: false, reachable: false, port: 0 };
        log(`connection_probe failed: ${error}`);
      }
      if (isOpen && O.resolveStep(step) === 1) render();
    }

    async function enter(next) {
      step = O.resolveStep(next);
      if (step === 1) runProbe();
      if (step === 6 && !tools) loadTools();
      if (step === 7) {
        // A preset picked in this run sets the login item here, where the switch and the
        // macOS read-back are on screen, never at the moment the preset is picked.
        if (presetThisRun) {
          const system = O.presetSystemValues(presetThisRun);
          presetThisRun = null;
          for (const [id, v] of Object.entries(system))
            if (value(id) !== v) await ui.setValue(id, v);
        }
        refreshLogin();
      }
      render();
    }

    async function go(next) {
      const to = O.resolveStep(next);
      await ui.setValue("onboarding.step", to);
      await enter(to);
    }

    async function finish() {
      await ui.setMany({
        "onboarding.version": O.CURRENT_VERSION,
        "onboarding.step": 0,
      });
      close();
    }

    function close() {
      isOpen = false;
      if (root) root.hidden = true;
      root?.replaceChildren();
    }

    function trap(e) {
      if (!isOpen || e.key !== "Tab") return;
      const items = [
        ...root.querySelectorAll("button:not([hidden]), input, select"),
      ].filter((n) => !n.disabled && n.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }

    function build() {
      root = el("div", { id: "onboarding", hidden: true });
      root.setAttribute("role", "dialog");
      root.setAttribute("aria-modal", "true");
      document.body.append(root);
      document.addEventListener("keydown", trap);
      ui.onLanguage(() => isOpen && render());
    }

    build();
    ui.onAction(async (name) => {
      if (name !== "onboarding") return;
      ui.closeSettings();
      await ui.setMany({ "onboarding.version": 0, "onboarding.step": 0 });
      api.open();
    });

    const api = {
      get isOpen() {
        return isOpen;
      },
      get step() {
        return O.resolveStep(step);
      },
      // Opens at the stored step: the flow resumes where it was left.
      open() {
        isOpen = true;
        root.hidden = false;
        enter(value("onboarding.step"));
      },
      close,
    };
    return api;
  };
})();
