// The light around the screen while Ocean is summoned (T-355). It takes no clicks and no keys;
// the app shows and hides it. This plays the entrance again each time, and shows how to call
// Ocean: the summon keys, and the name when the wake word is on.
(() => {
  const U = globalThis.OceanSurface;
  const T = U.T;

  function hints() {
    const box = document.querySelector(".hints");
    const keys = globalThis.OceanShortcuts.label(U.get("shortcuts.summon"));
    const chips = [];
    if (keys) chips.push(T("Press {0}", keys));
    if (U.get("voice.wake")) chips.push(T("Say “Ocean”"));
    box.replaceChildren(
      ...chips.map((text) =>
        U.el("span", { className: "hint", textContent: text }),
      ),
    );
  }

  U.start()
    .then(() => {
      hints();
      U.onChange(hints);
      return U.listen("glow-show", () => {
        hints();
        for (const part of document.querySelectorAll(".veil, .edge, .hints")) {
          part.style.animation = "none";
          void part.offsetWidth;
          part.style.animation = "";
        }
      });
    })
    .catch((e) => U.log(`glow fatal: ${e?.stack || e}`));
})();
