// The summon bar (T-347 S6, S7v talk): type and Ocean answers (`POST /talk`, a model turn with
// no tools). When the answer would act, Approve to run shows which profile would run it and why
// (`POST /ask` answers 428 until approved), and nothing runs until the user presses Run.
(() => {
  const U = globalThis.OceanSurface;
  const A = globalThis.OceanApprovals;
  const K = globalThis.OceanTalk;
  const { el, T } = U;
  const conv = K.conversation();

  // idle | sending | answer | confirm | running | done | taskconfirm | taskdone | error
  let state = { kind: "idle" };
  let prompt = "";
  let input;

  const hide = () => U.hide("summon");
  // A card waiting for the owner's yes: Esc cancels it and a click elsewhere keeps the bar open.
  const waiting = () =>
    state.kind === "confirm" || state.kind === "taskconfirm";

  // The AI that answers (T-348 S3): one button on the bar that moves to the next provider that
  // can answer. The service keeps the choice; the bar only shows it and asks to change it.
  let view = null;
  let switching = false;

  async function loadProviders() {
    view = K.providerView(
      await U.request("/talk/providers", "GET").catch(() => null),
    );
    render();
  }

  async function nextAI() {
    const next = K.nextProvider(view);
    if (!next || switching) return;
    switching = true;
    render();
    const reply = await U.request("/talk/provider", "POST", {
      provider: next.id,
    }).catch(() => null);
    switching = false;
    // A refused change leaves the old choice; read the listing again either way.
    view = K.providerView(reply) ?? view;
    if (!reply?.ok) await loadProviders();
    else render();
  }

  function render() {
    document.body.replaceChildren();
    input = el("textarea", {
      placeholder: T("Ask or tell Ocean. Enter sends, Esc closes."),
      value: prompt,
      disabled: state.kind === "sending" || state.kind === "running",
    });
    input.setAttribute("aria-label", T("Request"));
    input.addEventListener("input", () => {
      prompt = input.value;
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        talk();
      }
    });
    const capsule = el(
      "div",
      { className: "capsule" },
      el("span", { className: "orb" }),
      input,
      aiButton(),
      el("button", {
        className: "kbd",
        textContent: "Esc",
        title: T("Close"),
        onclick: hide,
      }),
    );
    // Nothing to say yet: the bar stands alone.
    if (state.kind !== "idle")
      document.body.append(el("div", { className: "panel" }, status()));
    document.body.append(capsule);
    if (!input.disabled && !waiting()) input.focus();
  }

  function aiButton() {
    if (!view?.current) return "";
    const name = view.current.name;
    const button = el("button", {
      className: "mono",
      textContent: name,
      title: T("Switch the AI that answers"),
      disabled: switching || !K.nextProvider(view),
      onclick: nextAI,
    });
    button.setAttribute("aria-label", `${T("AI provider")}: ${name}`);
    return button;
  }

  function status() {
    const box = el("div", { className: "answer" });
    box.setAttribute("aria-live", "polite");
    switch (state.kind) {
      case "sending":
        box.append(
          el("span", { className: "dim", textContent: T("Asking Ocean…") }),
        );
        break;
      case "confirm": {
        const run = el("button", {
          className: "primary",
          textContent: T("RUN"),
          onclick: () => send(true),
        });
        box.append(
          el("div", {
            textContent: T(
              "This runs as the {0} profile.",
              state.profile || "?",
            ),
          }),
          el("div", { className: "dim", textContent: state.why }),
          el(
            "div",
            { className: "row", style: "margin-top:10px" },
            run,
            el("button", {
              textContent: T("CANCEL"),
              onclick: () => {
                state = { kind: "idle" };
                render();
              },
            }),
          ),
        );
        queueMicrotask(() => run.focus());
        break;
      }
      case "taskconfirm": {
        const create = el("button", {
          className: "primary",
          textContent: T("CREATE"),
          onclick: createTask,
        });
        box.append(
          el("div", {
            textContent: T(
              "Create task {0} in {1}?",
              state.nextId || "?",
              state.project || "?",
            ),
          }),
          el("div", {
            className: "dim",
            textContent: state.title,
            dir: "auto",
          }),
          el(
            "div",
            { className: "row", style: "margin-top:10px" },
            create,
            el("button", {
              textContent: T("CANCEL"),
              onclick: () => {
                state = { kind: "idle" };
                render();
              },
            }),
          ),
        );
        queueMicrotask(() => create.focus());
        break;
      }
      case "taskdone":
        box.append(
          el("div", {
            className: "ok",
            textContent: T("Created {0}: {1}", state.id, state.title),
          }),
        );
        break;
      case "answer": {
        box.append(
          el("div", {
            className: "dim",
            textContent: state.heard,
            dir: "auto",
          }),
          el("div", {
            className: "talk-say",
            textContent: state.say,
            dir: "auto",
          }),
        );
        const copy = el("button", {
          textContent: T("Copy"),
          onclick: () => {
            navigator.clipboard?.writeText(state.say).catch(() => {});
            copy.textContent = T("Copied");
          },
        });
        const buttons = el("div", {
          className: "row",
          style: "margin-top:10px",
        });
        if (state.action)
          buttons.append(
            el("button", {
              className: "primary",
              textContent: T("APPROVE TO RUN"),
              title: state.action,
              onclick: () => {
                prompt = state.action;
                send(false);
              },
            }),
          );
        buttons.append(copy);
        box.append(buttons);
        break;
      }
      case "running":
        box.append(
          el("span", {
            className: "dim",
            textContent: T(
              "Running as {0}. You can close this; the run shows on the dashboard.",
              state.profile || "?",
            ),
          }),
        );
        break;
      case "done":
        box.append(
          el("div", {
            className: "ok",
            textContent: T("Finished: {0}", state.status || "?"),
          }),
          el("div", { className: "dim mono", textContent: state.sessionId }),
        );
        break;
      case "error":
        box.append(
          el("div", { className: "red", textContent: T(state.message) }),
        );
        break;
    }
    return box;
  }

  // "create task ...": ask the service what it would create, then wait for the owner's yes.
  async function previewTask(title) {
    state = { kind: "sending" };
    render();
    state = K.taskStep(await U.request("/tasks", "POST", { title }));
    render();
  }

  async function createTask() {
    if (state.kind !== "taskconfirm") return;
    const { title, project } = state;
    state = { kind: "sending" };
    render();
    state = K.taskStep(
      await U.request("/tasks", "POST", { title, project, confirmed: true }),
    );
    if (state.kind === "taskdone") prompt = "";
    render();
  }

  async function talk() {
    if (state.kind === "sending" || state.kind === "running") return;
    // A task command is not a question for the model, so it works with AI switched off too.
    const title = K.taskIntent(prompt);
    if (title) return previewTask(title);
    const body = K.request(conv, prompt);
    if (!body) return;
    state = { kind: "sending" };
    render();
    const step = K.replyStep(await U.request("/talk", "POST", body));
    if (step.kind === "answer") {
      K.remember(conv, body.text, step.say);
      state = { ...step, heard: body.text };
      prompt = "";
      // Aloud too when "The eye speaks" is on; the app checks.
      U.invoke("speak", { text: step.say, lang: K.lang(step.say) }).catch(
        () => {},
      );
    } else state = step;
    render();
  }

  async function send(approved) {
    const text = A.cleanPrompt(prompt);
    if (!text || state.kind === "sending" || state.kind === "running") return;
    const asked = state.kind === "confirm" ? state : null;
    state = approved
      ? { kind: "running", profile: asked?.profile }
      : { kind: "sending" };
    render();
    const body = { prompt: text };
    if (approved) {
      body.approved = true;
      // Run the profile the user saw, not a fresh routing guess.
      if (asked?.profile) body.profile = asked.profile;
    }
    const reply = await U.request("/ask", "POST", body);
    state = A.askStep(reply);
    if (state.kind === "done") prompt = "";
    render();
  }

  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    if (waiting()) {
      state = { kind: "idle" };
      render();
    } else hide();
  });
  // A click on another app closes the bar, like Spotlight. A run keeps going.
  window.addEventListener("blur", () => {
    if (!waiting()) hide();
  });
  // The window is taller than the bar: a click on the empty part is a click outside.
  document.addEventListener("pointerdown", (e) => {
    const outside = [document.body, document.documentElement].includes(
      e.target,
    );
    if (outside && !waiting()) hide();
  });
  window.addEventListener("focus", () => {
    input?.focus();
    // The eye's menu may have changed the AI since the bar was last open.
    loadProviders();
  });

  // The eye's panel opens the bar with the question already typed. Nothing is sent.
  function prefill(value) {
    const text = A.cleanPrompt(value?.text);
    if (!text) return;
    prompt = text;
    state = { kind: "idle" };
    render();
    input?.focus();
  }

  U.onChange(() => render());
  U.start()
    .then(async () => {
      render();
      loadProviders();
      // The bar rises each time it is called.
      await U.listen("summon-visible", (event) => {
        document.body.classList.remove("rise");
        if (!event.payload) return;
        void document.body.offsetWidth;
        document.body.classList.add("rise");
      });
      document.body.classList.add("rise");
      await U.listen("summon-prefill", (event) => prefill(event.payload));
      prefill(await U.invoke("window_payload", { label: "summon" }));
    })
    .catch((e) => U.log(`summon fatal: ${e?.stack || e}`));
})();
