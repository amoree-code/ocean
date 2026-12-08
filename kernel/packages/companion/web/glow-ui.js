// The light around the screen while Ocean is summoned (T-355). It takes no clicks and no keys;
// the app shows and hides it. This only plays the entrance again each time.
(() => {
  const U = globalThis.OceanSurface;
  U.start()
    .then(() =>
      U.listen("glow-show", () => {
        for (const part of document.querySelectorAll(".veil, .edge")) {
          part.style.animation = "none";
          void part.offsetWidth;
          part.style.animation = "";
        }
      }),
    )
    .catch((e) => U.log(`glow fatal: ${e?.stack || e}`));
})();
