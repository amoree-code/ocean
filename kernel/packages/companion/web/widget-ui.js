// The desktop widget (T-350, plan phase 7). It shows what the hub already knows: the count
// that needs you, what is running and the next waiting items. Thin like the other surfaces:
// state comes from the Rust hub, nothing here reads the API or acts on an item. Drag moves it,
// double-click opens the dashboard.
(() => {
  const U = globalThis.OceanSurface;
  const W = globalThis.OceanWidget;
  const { invoke, listen, el, T } = U;

  let hub = null;
  let lists = null;

  function runningText(view) {
    if (view.running === null) return T("Runs: unknown");
    if (!view.running) return T("Nothing running");
    return view.running === 1
      ? T("Running: {0}", view.runningName || "1")
      : T(
          "Running: {0} and {1} more",
          view.runningName || "",
          view.running - 1,
        );
  }

  // "2 need you" when something waits; otherwise the eye's own state words.
  function headline(view) {
    if (view.state === "offline") return T("Not connected");
    if (view.state === "needs-you")
      return view.count === 1
        ? T("1 needs you")
        : T("{0} need you", view.count);
    return T(view.label);
  }

  function render() {
    const size = W.sizeOf(U.get("widget.size"));
    const view = W.widgetView(hub, lists, size);
    const root = document.documentElement;
    root.dataset.state = view.state;
    root.dataset.size = size;
    document.body.replaceChildren();
    const head = el(
      "div",
      { className: "widget-head" },
      el("span", { className: "widget-orb" }),
      el("span", { className: "widget-count", textContent: headline(view) }),
    );
    document.body.append(head);
    if (size === "small") return;
    if (!view.reachable) return;
    if (!view.items.length)
      document.body.append(
        el("div", {
          className: "dim widget-line",
          textContent: T("Nothing is waiting."),
        }),
      );
    for (const item of view.items)
      document.body.append(
        el("div", {
          className: `widget-line${item.risks.length ? " red" : ""}`,
          textContent: item.title,
        }),
      );
    if (view.more)
      document.body.append(
        el("div", {
          className: "dim widget-line",
          textContent: T("{0} more", view.more),
        }),
      );
    if (size === "large")
      document.body.append(
        el("div", {
          className: "dim widget-line",
          textContent: runningText(view),
        }),
      );
    if (view.items.length)
      document.body.append(
        el("button", {
          className: "primary widget-review",
          textContent: T("Review"),
          onclick: () => invoke("dashboard_show"),
        }),
      );
  }

  async function refresh() {
    [hub, lists] = await Promise.all([
      invoke("hub_state"),
      invoke("hub_lists"),
    ]);
    render();
  }

  let press = null;
  document.addEventListener("mousedown", (e) => {
    if (e.button === 0) press = { x: e.screenX, y: e.screenY, dragged: false };
  });
  document.addEventListener("mousemove", (e) => {
    if (!press || press.dragged || !(e.buttons & 1)) return;
    if (Math.hypot(e.screenX - press.x, e.screenY - press.y) < 4) return;
    press.dragged = true;
    window.__TAURI__.window.getCurrentWindow().startDragging();
  });
  document.addEventListener("mouseup", () => {
    press = null;
  });
  document.addEventListener("dblclick", () => invoke("dashboard_show"));

  (async () => {
    await U.start();
    U.onChange(render);
    await listen("hub-state", (event) => {
      hub = event.payload;
      render();
    });
    await listen("hub-lists", (event) => {
      lists = event.payload;
      render();
    });
    refresh().catch((error) => U.log(`widget: ${error}`));
  })();
})();
