// WCAG AA for the shared UI themes (packages/ui/src/home.css): every text colour on every
// surface it can sit on reaches 4.5:1.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(
  new URL("../../ui/src/home.css", import.meta.url),
  "utf8",
);

const blocks = {
  dark: css.match(/^:host \{([^}]*)\}/m)?.[1],
  paper: css.match(/^:host\(\[data-theme="paper"\]\) \{([^}]*)\}/m)?.[1],
  contrast: css.match(/^:host\(\[data-theme="contrast"\]\) \{([^}]*)\}/m)?.[1],
};

const TEXT = [
  "paper",
  "dim",
  "signal-red",
  "status-ok",
  "status-warn",
  "status-info",
  "accent",
];
const SURFACES = ["ink", "panel", "raised"];
// 4.36:1, so home.css keeps red text off the raised surface in the dark theme.
const NEVER_PAIRED = new Set(["dark: signal-red on raised"]);

const colour = (block, name) => {
  const hex = block.match(
    new RegExp(`--color-${name}:\\s*#([0-9a-f]{3,6})\\b`, "i"),
  )?.[1];
  assert.ok(hex, `--color-${name} is not a hex colour`);
  return hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
};

const luminance = (hex) => {
  const [r, g, b] = [0, 2, 4].map((at) => {
    const v = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const ratio = (a, b) => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
};

for (const [theme, block] of Object.entries(blocks)) {
  test(`${theme} theme text colours reach WCAG AA on every surface`, () => {
    assert.ok(block, `home.css lost its ${theme} theme block`);
    const low = TEXT.flatMap((text) =>
      SURFACES.map((surface) => ({
        pair: `${text} on ${surface}`,
        ratio: ratio(colour(block, text), colour(block, surface)),
      })),
    ).filter((p) => p.ratio < 4.5 && !NEVER_PAIRED.has(`${theme}: ${p.pair}`));
    assert.deepEqual(low, []);
  });
}

test("text on a primary button is readable in every theme", () => {
  for (const [theme, block] of Object.entries(blocks)) {
    const [hi, lo] = ["on-primary", "primary"]
      .map((name) => luminance(colour(block, name)))
      .sort((a, b) => b - a);
    assert.ok((hi + 0.05) / (lo + 0.05) >= 4.5, theme);
  }
});
