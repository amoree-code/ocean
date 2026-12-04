// The floating eye (T-347 S7, plan section 5). It shows the hub's state, opens a peek on hover
// and the mini panel on click, toggles the dashboard on double-click, moves on drag and opens
// its menu on right-click. Events worth saying become bubbles beside it. Thin like the other
// surfaces: state comes from the Rust hub, every call goes through it.
(() => {
  const U = globalThis.OceanSurface;
  const P = globalThis.OceanPresence;
  const A = globalThis.OceanApprovals;
  const { invoke, listen, T } = U;

  const eye = document.getElementById("eye");
  const badge = eye.querySelector(".badge");
  eye.querySelector(".art").innerHTML = globalThis.OceanEyeArt || "";
  // The avatar file pins its colour; the eye takes the colour of its state instead.
  eye.querySelector("svg")?.removeAttribute("color");

  const BUBBLE_MS = 8000;
  const CLICK_MS = 250;
  const HOVER_MS = 400;

  let hub = null;
  const local = { listening: false, speaking: false, failedAt: 0 };
  let lastBubbleAt = 0;
  let speakingTimer;
  let idleHidden = false;
  let peekOpen = false;

  function render() {
    const { state, count } = P.eyeState(hub, { ...local, now: Date.now() });
    eye.dataset.state = state;
    const label = T(P.LABELS[state]);
    eye.title = count ? `${label} · ${count}` : label;
    eye.setAttribute("aria-label", eye.title);
    const show = state === "offline" ? "!" : count > 0 ? String(count) : "";
    badge.hidden = !show;
    badge.textContent = show;
    const root = document.documentElement.style;
    root.setProperty("--eye-px", `${P.eyePx(U.get("presence.size"))}px`);
    root.setProperty(
      "--eye-idle-opacity",
      String((Number(U.get("presence.opacity")) || 100) / 100),
    );
    const hide = P.hideWhileIdle(U.get, state);
    if (hide !== idleHidden) {
      idleHidden = hide;
      invoke("eye_idle_hidden", { hidden: hide });
    }
  }

  function say(bubble) {
    const now = new Date();
    if (!P.allowBubble(U.get, bubble, lastBubbleAt, now)) return;
    // The approval card is already opening for a new item: a bubble would only cover it.
    if (bubble.kind === "needsYou" && A.route(U.get, now) === "card") return;
    lastBubbleAt = now.getTime();
    peekOpen = false;
    invoke("eye_popover", {
      mode: "bubble",
      payload: {
        kind: bubble.kind,
        text: T(bubble.text, ...bubble.args),
        actions: bubble.actions,
        ms: BUBBLE_MS,
      },
    });
    local.speaking = true;
    clearTimeout(speakingTimer);
    speakingTimer = setTimeout(() => {
      local.speaking = false;
      render();
    }, BUBBLE_MS);
    render();
  }

  // Pointer: a press that moves is a drag (the system moves the window); one that does not is a
  // click, held back briefly so a double-click can claim it.
  let press = null;
  let clickTimer;
  let hoverTimer;
  eye.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    press = { x: e.screenX, y: e.screenY, dragged: false };
  });
  eye.addEventListener("pointermove", (e) => {
    if (!press || press.dragged || !(e.buttons & 1)) return;
    if (Math.hypot(e.screenX - press.x, e.screenY - press.y) < 4) return;
    press.dragged = true;
    clearTimeout(hoverTimer);
    window.__TAURI__.window.getCurrentWindow().startDragging();
  });
  eye.addEventListener("click", () => {
    const dragged = press?.dragged;
    press = null;
    if (dragged) return;
    clearTimeout(clickTimer);
    clickTimer = setTimeout(openPanel, CLICK_MS);
  });
  eye.addEventListener("dblclick", () => {
    clearTimeout(clickTimer);
    invoke("dashboard_toggle");
  });
  eye.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    clearTimeout(hoverTimer);
    invoke("eye_menu").catch((error) => U.log(`eye menu: ${error}`));
  });
  // Hover comes from Rust (it watches the cursor; the page gets no pointer events while
  // another app is active). Pointer enter and leave would only work while Ocean is in front.
  function hover(over) {
    clearTimeout(hoverTimer);
    if (over) {
      hoverTimer = setTimeout(() => {
        if (press) return;
        peekOpen = true;
        invoke("eye_popover", { mode: "peek", payload: null });
      }, HOVER_MS);
    } else if (peekOpen) {
      peekOpen = false;
      U.hide("eyepop");
    }
  }

  function openPanel() {
    peekOpen = false;
    clearTimeout(hoverTimer);
    invoke("eye_popover", { mode: "panel", payload: null });
  }

  U.onChange(render);
  U.start()
    .then(async () => {
      hub = await invoke("hub_state");
      render();
      await listen("hub-state", (event) => {
        const prev = hub;
        hub = event.payload;
        render();
        say(P.bubbleForHub(prev, hub));
      });
      await listen("ocean-event", (event) => {
        if (event.payload?.type !== "run") return;
        const run = event.payload.data;
        if (run?.state === "failed") local.failedAt = Date.now();
        render();
        say(P.bubbleForRun(run));
      });
      await listen("eye-hover", (event) => hover(!!event.payload));
      await listen("summon-visible", (event) => {
        local.listening = !!event.payload;
        render();
      });
      // Hold to talk (S7v): the eye listens while the keys are down and while the speech turns
      // into text. A failure is said right away: the user just pressed the keys and is waiting.
      await listen("voice-state", (event) => {
        const phase = event.payload?.phase;
        local.listening = phase === "listening" || phase === "transcribing";
        render();
        if (phase !== "error") return;
        lastBubbleAt = Date.now();
        invoke("eye_popover", {
          mode: "bubble",
          payload: {
            kind: "errors",
            text: T(event.payload.message || "Listening failed."),
            actions: [],
            ms: BUBBLE_MS,
          },
        });
      });
      // A pack downloads in the background while the owner does other things: say when it is
      // ready, or why it failed (a cancel was the owner's own click and says nothing).
      await listen("voice-pack-done", (event) => {
        const p = event.payload || {};
        if (!p.ok && p.error === "cancelled") return;
        const name = T(p.label || p.id);
        lastBubbleAt = Date.now();
        invoke("eye_popover", {
          mode: "bubble",
          payload: {
            kind: p.ok ? "runs" : "errors",
            text: p.ok
              ? T("{0} is ready to listen.", name)
              : T("{0}: {1}", name, T(p.error || "failed")),
            actions: [],
            ms: BUBBLE_MS,
          },
        });
      });
      // The error look and "hide while idle" depend on time passing, not only on events.
      setInterval(render, 5000);
    })
    .catch((e) => U.log(`eye fatal: ${e?.stack || e}`));
})();
