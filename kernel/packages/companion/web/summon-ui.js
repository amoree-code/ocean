// The summon bar (T-347 S6, S7v talk): type and Ocean answers (`POST /talk`, a model turn with
// no tools). When the answer would act, Approve to run shows which profile would run it and why
// (`POST /ask` answers 428 until approved), and nothing runs until the user presses Run.
(() => {
  const U = globalThis.OceanSurface;
  const A = globalThis.OceanApprovals;
  const K = globalThis.OceanTalk;
  const { el, T } = U;
  const conv = K.conversation();

  // idle | sending | answer | confirm | running | done | error
  let state = { kind: "idle" };
  let prompt = "";
  let input;

  const hide = () => U.hide("summon");

  function render() {
    document.body.replaceChildren();
    const head = el(
      "div",
      { className: "row" },
      el("span", { className: "mono dim grow", textContent: T("ASK OCEAN") }),
      el("button", {
        className: "icon",
        textContent: "✕",
        title: T("Close"),
        onclick: hide,
      }),
    );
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
    document.body.append(head, input, status());
    if (!input.disabled && state.kind !== "confirm") input.focus();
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
        if (state.action) {
          const approve = el("button", {
            className: "primary",
            textContent: T("APPROVE TO RUN"),
            title: state.action,
            onclick: () => {
              prompt = state.action;
              send(false);
            },
          });
          box.append(
            el("div", { className: "row", style: "margin-top:10px" }, approve),
          );
        }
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

  async function talk() {
    const body = K.request(conv, prompt);
    if (!body || state.kind === "sending" || state.kind === "running") return;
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
    if (state.kind === "confirm") {
      state = { kind: "idle" };
      render();
    } else hide();
  });
  // A click on another app closes the bar, like Spotlight. A run keeps going.
  window.addEventListener("blur", () => {
    if (state.kind !== "confirm") hide();
  });
  window.addEventListener("focus", () => input?.focus());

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
      await U.listen("summon-prefill", (event) => prefill(event.payload));
      prefill(await U.invoke("window_payload", { label: "summon" }));
    })
    .catch((e) => U.log(`summon fatal: ${e?.stack || e}`));
})();
