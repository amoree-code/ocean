// The floating eye (T-347 S7, plan section 5). It shows the hub's state, opens a peek on hover
// and the mini panel on click, toggles the dashboard on double-click, moves on drag and opens
// its menu on right-click. Events worth saying become bubbles beside it. Thin like the other
// surfaces: state comes from the Rust hub, every call goes through it.
(() => {
  const U = globalThis.OceanSurface;
  const P = globalThis.OceanPresence;
  const A = globalThis.OceanApprovals;
  const K = globalThis.OceanTalk;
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
  const local = {
    listening: false,
    speaking: false, // a bubble is showing
    voice: false, // the Mac is saying something
    thinking: false, // waiting for an answer
    session: false, // a voice session listens between answers
    sessionFresh: false, // the session has not heard its first sentence yet
    failedAt: 0,
  };
  let lastBubbleAt = 0;
  let speakingTimer;
  let idleHidden = false;
  let peekOpen = false;

  function render() {
    const { state, count } = P.eyeState(hub, {
      ...local,
      // In a session the eye listens whenever it is not thinking or speaking.
      listening:
        local.listening || (local.session && !local.thinking && !local.voice),
      speaking: local.speaking || local.voice,
      now: Date.now(),
    });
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
    talkBox = null;
    const text = T(bubble.text, ...bubble.args);
    invoke("eye_popover", {
      mode: "bubble",
      payload: {
        kind: bubble.kind,
        text,
        actions: bubble.actions,
        ms: BUBBLE_MS,
      },
    });
    // Aloud too, when "The eye speaks" is on (the app checks; off by default).
    if (U.get("voice.speak"))
      invoke("speak", {
        text,
        lang: globalThis.OceanI18n?.lang,
      }).catch((error) => U.log(`speak: ${error}`));
    local.speaking = true;
    clearTimeout(speakingTimer);
    speakingTimer = setTimeout(() => {
      local.speaking = false;
      render();
    }, BUBBLE_MS);
    render();
  }

  // A conversation (S7v talk): what the owner said goes to Ocean, the answer shows beside the
  // eye and is spoken. Nothing here acts on its own: an answer that would act asks first. In a
  // voice session (S7v session) a spoken yes runs a safe action through `POST /ask` and the
  // result is said; a risky one waits for the held Approve. Rust listens between answers until
  // the eye frees it ("free"), and a goodbye ends the session ("end").
  const conv = K.conversation();
  let talkTurn = 0;
  const line = (key, heardText) =>
    K.lineIn(key, heardText, globalThis.OceanStringsAr);
  let pending = null; // { action, at }: an action waiting for a spoken yes or no
  // What the talk box shows: "wait" (listening or thinking) or "answer" (being said). An answer
  // closes when its voice ends, not on a timer (the owner, 2026-12-05); `ms` is only a fallback
  // for when no voice comes.
  let talkBox = null;
  function showTalk(payload, ms, kind = "wait") {
    lastBubbleAt = Date.now();
    peekOpen = false;
    talkBox = kind;
    invoke("eye_popover", {
      mode: "talk",
      payload: {
        ...payload,
        hint: local.session ? T(K.LINES.hint) : "",
        ms,
      },
    });
  }
  const session = (op) =>
    invoke("voice_session", { op }).catch((error) =>
      U.log(`voice session: ${error}`),
    );
  // Says a line, then lets the session listen again (the voice is live before this returns, so
  // the microphone stays shut until it ends).
  // `spoken`: what a streamed answer already said; only the rest is added to it.
  async function answer(payload, ms, spoken = "") {
    // A risky offer keeps its box: the Approve button in it is the only way to run it.
    const keep = payload.action && payload.byHand;
    showTalk(payload, keep ? ms : ms * 2, keep ? "keep" : "answer");
    const line = payload.say || payload.error;
    if (spoken && payload.say) {
      const rest = K.unspoken(payload.say, spoken);
      if (rest)
        await invoke("speak_more", { text: rest, lang: K.lang(rest) }).catch(
          (error) => U.log(`speak: ${error}`),
        );
      // All of it was said before the reply came: the box goes as it would at the voice's end.
      else if (!local.voice && !keep)
        setTimeout(() => {
          if (talkBox !== "answer" || local.voice) return;
          talkBox = null;
          U.hide("eyepop");
        }, 700);
    } else if (line)
      await invoke("speak_now", { text: line, lang: K.lang(line) }).catch(
        (error) => U.log(`speak: ${error}`),
      );
    session("free");
  }

  // A streamed answer's sentences, as they are said: the box shows them and the eye stops
  // thinking. Only for the turn still waiting.
  function streamed(payload) {
    if (payload?.id !== talkTurn || !local.thinking) return;
    local.thinking = false;
    render();
    showTalk({ heard: streamHeard, say: payload.text }, 70_000);
  }
  let streamHeard = "";

  async function heard(payload) {
    const text = String(payload?.text ?? "").trim();
    U.log(
      `heard: ${text.length} chars, session ${local.session}, offer ${!!pending}`,
    );
    if (!text) return session("free");
    if (pending && Date.now() - pending.at > K.PENDING_MS) pending = null;
    if (pending) {
      const said = K.consent(text);
      const action = pending.action;
      pending = null;
      // The words stay in this Mac's log, to tune the yes and no lists.
      U.log(`consent: ${said ?? "neither"} (${K.words(text).join(" ")})`);
      if (said === "yes") return run(action, text);
      if (said === "no") {
        const say = line("declined", text);
        return answer({ heard: text, say }, K.bubbleMs(say));
      }
      // Neither: a new request, and the offer lapses.
    }
    // A session's first sentence is a request, never a goodbye: a tap of the keys on silence
    // can come back as "شكراً" from the recognizer, which ended a session as it began.
    const opening = local.sessionFresh;
    local.sessionFresh = false;
    if (local.session && !opening && K.goodbye(text)) {
      const say = line("bye", text);
      showTalk({ heard: text, say }, 8000, "answer");
      session("end");
      invoke("speak_now", { text: say, lang: K.lang(say) }).catch(() => {});
      return;
    }
    return talk(text);
  }

  // An action the owner just said yes to: the same approved /ask the summon bar sends.
  async function run(action, said) {
    const turn = ++talkTurn;
    session("hold");
    local.thinking = true;
    render();
    const onIt = line("onIt", said);
    showTalk({ heard: said, say: onIt }, 15 * 60_000, "wait");
    invoke("speak_now", { text: onIt, lang: K.lang(onIt) }).catch(() => {});
    const step = A.askStep(
      await U.request("/ask", "POST", { prompt: action, approved: true }),
    );
    if (turn !== talkTurn) return;
    local.thinking = false;
    render();
    let say;
    if (step.kind === "error") say = T(step.message);
    else if (step.status === "completed")
      say = K.spoken(step.answer) || line("done", said);
    else say = line("failed", said);
    U.log(`voice approval: ${step.kind} ${step.status || ""}`);
    K.remember(conv, said, say);
    await answer({ heard: action, say }, K.bubbleMs(say));
  }

  async function talk(text) {
    const body = K.request(conv, text);
    if (!body) return session("free");
    const turn = ++talkTurn;
    local.thinking = true;
    render();
    showTalk({ heard: body.text }, 70_000);
    streamHeard = body.text;
    // Streamed: the app says each sentence as it comes and returns what it said.
    const reply = await invoke("talk", { body, id: turn }).catch((error) => {
      U.log(`talk: ${error}`);
      return null;
    });
    if (turn !== talkTurn) return; // a newer question took over
    local.thinking = false;
    const step = K.replyStep(reply);
    render();
    const spoken = reply?.spoken || "";
    if (step.kind !== "answer") {
      U.log(`talk: ${step.message}`);
      return answer({ heard: body.text, error: T(step.message) }, 8000);
    }
    U.log(
      `talk: answered, ${step.say.length} chars, ${spoken.length} streamed, action ${step.action ? (step.risky ? "risky" : "offered") : "none"}`,
    );
    let say = step.say;
    let byHand = false;
    if (step.action) {
      // The model's own flag, or a word the local guard knows: then only the held Approve.
      if (step.risky || K.riskyAction(step.action)) {
        byHand = true;
        if (!step.risky) say = `${say} ${line("byHand", say)}`;
      } else pending = { action: step.action, at: Date.now() };
    }
    K.remember(conv, body.text, say);
    await answer(
      { heard: body.text, say, action: step.action, byHand },
      K.bubbleMs(say),
      spoken,
    );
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
        talkBox = null;
        invoke("eye_popover", { mode: "peek", payload: null });
      }, HOVER_MS);
    } else if (peekOpen) {
      peekOpen = false;
      U.hide("eyepop");
    }
  }

  function openPanel() {
    peekOpen = false;
    talkBox = null;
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
      await listen("voice-heard", (event) => heard(event.payload));
      await listen("talk-say", (event) => streamed(event.payload));
      // The name alone: the talk box opens, waiting for the sentence.
      await listen("voice-wake", () =>
        showTalk({ ready: true }, 5 * 60_000, "wait"),
      );
      // The voice session (S7v session): on after a spoken request, off after a goodbye or a
      // quiet spell. An offer still waiting lapses with it.
      local.session = !!(await invoke("voice_session_state").catch(
        () => false,
      ));
      await listen("voice-session", (event) => {
        local.session = !!event.payload?.on;
        local.sessionFresh = local.session;
        if (!local.session) pending = null;
        // A box still waiting for a sentence goes with the session.
        if (!local.session && talkBox === "wait" && !local.thinking) {
          talkBox = null;
          U.hide("eyepop");
        }
        render();
      });
      // The voice itself (S7v speak): the eye talks for as long as the Mac is speaking.
      await listen("speech-state", (event) => {
        local.voice = !!event.payload;
        render();
        // The answer has been said: its box goes (a moment later, so the last word is seen).
        if (!local.voice && talkBox === "answer")
          setTimeout(() => {
            if (talkBox !== "answer" || local.voice) return;
            talkBox = null;
            U.hide("eyepop");
          }, 700);
      });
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
