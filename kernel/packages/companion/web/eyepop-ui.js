// The eye's popover (T-347 S7, plan 5.3): one window, three modes.
//   peek   (hover)  the top 3 waiting items, what is running, the cost today. Read only.
//   panel  (click)  the queue with Approve / Reject, an ask box, Open dashboard. Takes the keys.
//   bubble (event)  one short line with its actions; it goes away on its own.
//   talk   (voice)  what Ocean heard and its spoken answer (S7v talk); an answer that would act
//                   offers the approval flow instead of acting.
// A risky item (or any, by the confirm setting) is never approved from here: Review opens the
// approval card on it, where Approve has to be held.
(() => {
  const U = globalThis.OceanSurface;
  const A = globalThis.OceanApprovals;
  const P = globalThis.OceanPresence;
  const { el, T, invoke } = U;

  let mode = "peek";
  let payload = null;
  let items = [];
  let running = null;
  let cost = null;
  let reachable = true;
  let note = "";
  let busy = false;
  let draft = "";
  let bubbleTimer;
  let hovered = false;

  const hide = () => U.hide("eyepop");
  const todayKey = () => {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  // The queue and the runs come from the hub, which reads them once for every window.
  async function load() {
    const [lists, hub, spend] = await Promise.all([
      invoke("hub_lists"),
      invoke("hub_state"),
      mode === "peek" ? U.request("/cost?days=1&by=day", "GET") : null,
    ]);
    ({ reachable, items, running } = A.fromHub(lists, hub));
    if (spend) cost = spend.ok ? P.costToday(spend.json, todayKey()) : null;
    render();
  }

  async function act(item, op) {
    if (busy) return;
    busy = true;
    render();
    const done = await A.decide(U.request, item, op);
    const said = A.decideNote(done);
    busy = false;
    note = T(said.text, said.arg ?? T("no answer"));
    // Gone at once; the hub's next list confirms it.
    if (done.ok) items = A.without(items, item);
    render();
  }

  const review = (item) =>
    invoke("card_show", { focus: true, item: A.describe(item).id });

  function head(text, closable) {
    return el(
      "div",
      { className: "row" },
      el("span", { className: "mono dim grow", textContent: text }),
      closable
        ? el("button", {
            className: "icon",
            textContent: "✕",
            title: T("Close"),
            onclick: hide,
          })
        : null,
    );
  }

  function runningLine() {
    if (running === null) return T("Runs: unknown");
    if (!running.length) return T("Nothing running");
    const name = running[0].label || running[0].taskId || running[0].profile;
    return running.length === 1
      ? T("Running: {0}", name || "1")
      : T("Running: {0} and {1} more", name || "", running.length - 1);
  }

  function renderPeek() {
    document.body.append(
      head(reachable ? T("OCEAN") : T("Not connected"), false),
    );
    const list = el("div", { className: "pop-list" });
    if (!items.length)
      list.append(
        el("div", { className: "dim", textContent: T("Nothing is waiting.") }),
      );
    for (const item of items.slice(0, 3)) {
      const d = A.describe(item);
      list.append(
        el("div", {
          className: `pop-line${d.risks.length ? " red" : ""}`,
          textContent: `${d.risks.length ? "▲ " : "• "}${d.title}`,
        }),
      );
    }
    if (items.length > 3)
      list.append(
        el("div", {
          className: "dim mono",
          textContent: T("{0} more", items.length - 3),
        }),
      );
    document.body.append(
      list,
      el("div", { className: "mono dim pop-line", textContent: runningLine() }),
      el("div", {
        className: "mono dim",
        textContent:
          cost === null
            ? T("Cost today: unknown")
            : T("Cost today: {0}", `$${cost.toFixed(2)}`),
      }),
    );
  }

  function itemRow(item) {
    const d = A.describe(item);
    const confirm = A.needsConfirm(U.get("approvals.confirm"), item);
    const tags = el("div", { className: "risks mono" });
    for (const r of d.risks)
      tags.append(el("span", { className: "tag r", textContent: T(r) }));
    const buttons = el(
      "div",
      { className: "row" },
      confirm
        ? el("button", {
            className: "primary",
            textContent: T("REVIEW"),
            title: T("Opens the approval card, where Approve is held"),
            onclick: () => review(item),
          })
        : el("button", {
            className: "primary",
            textContent: T("APPROVE"),
            onclick: () => act(item, "approve"),
          }),
      el("button", {
        textContent: T("REJECT"),
        onclick: () => act(item, "reject"),
      }),
    );
    for (const b of buttons.querySelectorAll("button")) b.disabled = busy;
    return el(
      "div",
      { className: "pop-item" },
      el("div", {
        className: "pop-line",
        textContent: d.title,
        title: d.title,
      }),
      d.profile
        ? el("div", {
            className: "mono dim",
            textContent: T("Profile: {0}", d.profile),
          })
        : null,
      d.risks.length ? tags : null,
      buttons,
    );
  }

  function askBox() {
    const input = el("input", {
      type: "text",
      value: draft,
      placeholder: T("Ask Ocean…"),
    });
    input.setAttribute("aria-label", T("Request"));
    input.addEventListener("input", () => {
      draft = input.value;
    });
    const send = () => {
      const text = A.cleanPrompt(draft);
      if (!text) return;
      draft = "";
      hide();
      // The summon bar takes it from here: it shows the profile and waits for Run.
      invoke("summon_open", { text });
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        send();
      }
    });
    return el(
      "div",
      { className: "pop-ask" },
      input,
      el("button", { textContent: T("ASK"), onclick: send }),
    );
  }

  function renderPanel() {
    document.body.append(
      head(
        items.length
          ? T("{0} WAITING", items.length)
          : reachable
            ? T("OCEAN")
            : T("Not connected"),
        true,
      ),
    );
    const list = el("div", { className: "pop-list" });
    if (!items.length)
      list.append(
        el("div", { className: "dim", textContent: T("Nothing is waiting.") }),
      );
    for (const item of items) list.append(itemRow(item));
    document.body.append(
      list,
      el("div", { className: "mono dim pop-line", textContent: runningLine() }),
      askBox(),
      el(
        "div",
        { className: "row" },
        el("span", { className: "result dim grow", textContent: note }),
        el("button", {
          textContent: T("OPEN OCEAN"),
          onclick: () => {
            hide();
            invoke("dashboard_show");
          },
        }),
      ),
    );
    note = "";
  }

  function renderBubble() {
    const b = payload || {};
    document.body.classList.add(`bubble-${b.kind || "info"}`);
    const buttons = el("div", { className: "row" });
    for (const action of b.actions || []) {
      if (action === "review")
        buttons.append(
          el("button", {
            className: "primary",
            textContent: T("REVIEW"),
            onclick: () => invoke("card_show", { focus: true, item: null }),
          }),
        );
      if (action === "open")
        buttons.append(
          el("button", {
            textContent: T("OPEN OCEAN"),
            onclick: () => {
              hide();
              invoke("dashboard_show");
            },
          }),
        );
    }
    buttons.append(
      el("span", { className: "grow" }),
      el("button", {
        className: "icon",
        textContent: "✕",
        title: T("Close"),
        onclick: hide,
      }),
    );
    document.body.append(
      el("div", { className: "bubble-text grow", textContent: b.text || "" }),
      buttons,
    );
  }

  function renderTalk() {
    const b = payload || {};
    document.body.classList.add("talk");
    // Waiting (listening or thinking): a small state label over what was heard, large. Once Ocean
    // answers or fails, what was heard goes small and the answer is large.
    const waiting = !b.say && !b.error;
    const state = b.error
      ? ""
      : b.say
        ? ""
        : b.ready
          ? `${T("Listening")}…`
          : T("Thinking…");
    const small = waiting ? state : b.heard || "";
    const big = b.error ? b.error : b.say || b.heard || b.hint || "";
    const said = el("div", {
      className: `talk-say${b.error ? " red" : ""}${!b.error && !b.say && !b.heard ? " dim" : ""}`,
      textContent: big,
      dir: "auto",
    });
    said.setAttribute("aria-live", "polite");
    const buttons = el("div", { className: "row" });
    if (b.action)
      buttons.append(
        el("button", {
          className: "primary",
          textContent: T("APPROVE TO RUN"),
          title: b.action,
          onclick: () => {
            hide();
            invoke("summon_open", { text: b.action });
          },
        }),
      );
    buttons.append(
      el("button", {
        className: "primary",
        textContent: T("Done"),
        onclick: () => {
          // Closing the conversation also ends a voice session: the microphone goes quiet.
          invoke("speech_stop");
          invoke("voice_session", { op: "close" }).catch(() => {});
          hide();
        },
      }),
    );
    // Listening or thinking: the bars move until there is something to read.
    document.body.append(
      el(
        "div",
        { className: "capsule" },
        el("span", { className: "orb" }),
        el(
          "div",
          { className: "said" },
          el("div", {
            className: "talk-heard dim",
            textContent: small,
            dir: "auto",
          }),
          said,
        ),
        waiting
          ? el("div", { className: "eq" }, ...[...Array(26)].map(() => el("i")))
          : null,
        buttons,
      ),
    );
  }

  function render() {
    const input = document.activeElement?.tagName === "INPUT";
    document.body.replaceChildren();
    document.body.className = "";
    document.documentElement.classList.toggle("voice", mode === "talk");
    if (mode === "panel") renderPanel();
    else if (mode === "bubble") renderBubble();
    else if (mode === "talk") renderTalk();
    else renderPeek();
    if (mode === "panel" && input) document.querySelector("input")?.focus();
  }

  function open(message) {
    mode = message?.mode || "peek";
    payload = message?.payload ?? null;
    clearTimeout(bubbleTimer);
    render();
    // The voice bar rises once, not on every line of the answer.
    if (message?.fresh) document.body.classList.add("rise");
    if (mode === "bubble" || mode === "talk") {
      const ms = Number(payload?.ms) || 8000;
      const later = () => {
        if (hovered) bubbleTimer = setTimeout(later, 1000);
        else hide();
      };
      bubbleTimer = setTimeout(later, ms);
    } else load();
  }

  document.addEventListener("pointerenter", () => {
    hovered = true;
  });
  document.addEventListener("pointerleave", () => {
    hovered = false;
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hide();
  });
  // The panel goes away when another app is clicked, like a menu.
  window.addEventListener("blur", () => {
    if (mode === "panel") hide();
  });

  U.onChange(render);
  U.start()
    .then(async () => {
      await U.listen("eyepop", (event) => open(event.payload));
      // The hub read the queue or the runs again.
      await U.listen("hub-lists", () => {
        if (mode !== "bubble" && mode !== "talk") load();
      });
      const waiting = await invoke("window_payload", { label: "eyepop" });
      open(waiting || { mode: "peek", payload: null });
    })
    .catch((e) => U.log(`eyepop fatal: ${e?.stack || e}`));
})();
