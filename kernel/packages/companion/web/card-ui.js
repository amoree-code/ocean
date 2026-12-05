// The approval card (T-347 S6): the real approve surface. One queue item at a time, what will
// happen, its risks and the profile, with Approve and Reject. A risky item (or every item, by
// setting) needs Approve held down for a second. The card hides when the queue is empty.
(() => {
  const U = globalThis.OceanSurface;
  const A = globalThis.OceanApprovals;
  const { el, T } = U;
  const HOLD_MS = 1000;

  let items = [];
  let index = 0;
  let busy = false;
  let note = "";
  // The item to show first, when the eye's panel opened the card on one (Review).
  let wanted = null;

  const hide = () => U.hide("card");

  // The queue comes from the hub, which reads it once for every window.
  async function load() {
    const view = A.fromHub(
      await U.invoke("hub_lists"),
      await U.invoke("hub_state"),
    );
    if (!view.reachable) {
      note = T("Ocean is not reachable");
      render();
      return;
    }
    show(view.items);
  }

  function show(next) {
    const keep = wanted ?? (items[index] && A.describe(items[index]).id);
    wanted = null;
    items = next;
    const at = items.findIndex((i) => A.describe(i).id === keep);
    index = at >= 0 ? at : Math.min(index, Math.max(0, items.length - 1));
    if (!items.length) {
      hide();
      return;
    }
    render();
  }

  async function act(op) {
    const item = items[index];
    if (!item || busy) return;
    busy = true;
    const done = await A.decide(U.request, item, op);
    const said = A.decideNote(done);
    busy = false;
    note = T(said.text, said.arg ?? T("no answer"));
    // Gone at once; the hub's next list confirms it.
    if (done.ok) show(A.without(items, item));
    else render();
  }

  // Approve that has to be held: pointer or keyboard (Space / Enter) down starts the timer, up
  // before the end cancels it.
  function holdButton(onDone) {
    const button = el("button", { className: "primary" });
    button.append(el("span", { className: "fill" }), T("HOLD TO APPROVE"));
    let timer;
    const start = () => {
      if (timer) return;
      button.classList.add("holding");
      timer = setTimeout(() => {
        timer = undefined;
        button.classList.remove("holding");
        onDone();
      }, HOLD_MS);
    };
    const stop = () => {
      clearTimeout(timer);
      timer = undefined;
      button.classList.remove("holding");
    };
    button.addEventListener("pointerdown", start);
    for (const ev of ["pointerup", "pointerleave", "pointercancel", "blur"])
      button.addEventListener(ev, stop);
    button.addEventListener("keydown", (e) => {
      if ((e.key === " " || e.key === "Enter") && !e.repeat) {
        e.preventDefault();
        start();
      }
    });
    button.addEventListener("keyup", (e) => {
      if (e.key === " " || e.key === "Enter") stop();
    });
    return button;
  }

  function render() {
    document.body.replaceChildren();
    const item = items[index];
    const head = el(
      "div",
      { className: "row" },
      el("span", { className: "mono red", textContent: T("▲ NEEDS YOU") }),
      el("span", {
        className: "mono dim grow",
        textContent:
          items.length > 1 ? T("{0} of {1}", index + 1, items.length) : "",
      }),
      el("button", {
        className: "icon",
        textContent: "✕",
        title: T("Close"),
        onclick: hide,
      }),
    );
    document.body.append(head);
    if (!item) {
      document.body.append(
        el("div", {
          className: "dim",
          textContent: note || T("Nothing is waiting."),
        }),
      );
      return;
    }
    const d = A.describe(item);
    const risks = el("div", { className: "risks mono" });
    if (d.risks.length)
      for (const r of d.risks)
        risks.append(el("span", { className: "tag r", textContent: T(r) }));
    else
      risks.append(
        el("span", { className: "tag", textContent: T("Can be undone") }),
      );

    const confirm = A.needsConfirm(U.get("approvals.confirm"), item);
    const approve = confirm
      ? holdButton(() => act("approve"))
      : el("button", {
          className: "primary",
          textContent: T("APPROVE"),
          onclick: () => act("approve"),
        });
    const actions = el(
      "div",
      { className: "row" },
      approve,
      el("button", { textContent: T("REJECT"), onclick: () => act("reject") }),
      el("span", { className: "grow" }),
      items.length > 1
        ? el("button", {
            textContent: T("NEXT"),
            onclick: () => {
              index = (index + 1) % items.length;
              note = "";
              render();
            },
          })
        : null,
      el("button", {
        textContent: T("OPEN OCEAN"),
        onclick: () => U.invoke("dashboard_show"),
      }),
    );
    for (const b of actions.querySelectorAll("button")) b.disabled = busy;
    document.body.append(
      el("div", { className: "title", textContent: d.title }),
      el("div", {
        className: "mono dim",
        textContent: d.profile ? T("Profile: {0}", d.profile) : "",
      }),
      risks,
      el("span", { className: "grow" }),
      actions,
      el("div", { className: "result dim", textContent: note }),
    );
    note = "";
  }

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hide();
    else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      if (items.length < 2) return;
      const step =
        (e.key === "ArrowRight") === (document.documentElement.dir !== "rtl")
          ? 1
          : -1;
      index = (index + step + items.length) % items.length;
      render();
    }
  });

  U.onChange(() => render());
  U.start()
    .then(async () => {
      await load();
      // The queue changed somewhere (dashboard, CLI, another client): show what is left.
      await U.listen("hub-lists", () => load());
      // Shown again by the shortcut or a new item: read the queue fresh.
      window.addEventListener("focus", load);
      await U.listen("card-refresh", (event) => {
        wanted = event.payload?.item ?? null;
        load();
      });
    })
    .catch((e) => U.log(`card fatal: ${e?.stack || e}`));
})();
