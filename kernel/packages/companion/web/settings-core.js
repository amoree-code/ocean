// Settings core: the registry, validation, and the pure parts of the theme layers. No DOM and
// no Tauri here, so it runs under Node for tests. Every setting is one registry entry; the
// panel, search, reset and import/export are generated from it.
(() => {
  const CATEGORIES = [
    { id: "general", label: "General" },
    { id: "appearance", label: "Appearance" },
  ];

  // Semantic colour tokens a user may override (all opaque hex). `css` is the variable name the
  // shared UI reads; `base` is its shipped meaning.
  const TOKENS = [
    { id: "ink", css: "--color-ink", label: "Background" },
    { id: "panel", css: "--color-panel", label: "Panel" },
    { id: "raised", css: "--color-raised", label: "Raised surface" },
    { id: "paper", css: "--color-paper", label: "Text" },
    { id: "dim", css: "--color-dim", label: "Dim text" },
    { id: "faint", css: "--color-faint", label: "Faint lines" },
    { id: "red", css: "--color-signal-red", label: "Alert red" },
    { id: "ok", css: "--color-status-ok", label: "OK" },
    { id: "warn", css: "--color-status-warn", label: "Warning" },
    { id: "info", css: "--color-status-info", label: "Info" },
  ];

  // Text on background pairs the contrast meter checks (token ids).
  const PAIRS = [
    ["paper", "ink"],
    ["paper", "panel"],
    ["dim", "ink"],
    ["dim", "panel"],
    ["red", "panel"],
    ["ok", "panel"],
    ["warn", "panel"],
    ["info", "panel"],
  ];

  const FONT_ROLES = [
    { id: "display", css: "--font-family-display", label: "Display font" },
    { id: "body", css: "--font-family-body", label: "Body font" },
    { id: "mono", css: "--font-family-mono", label: "Monospace font" },
    { id: "arabic", css: "--font-family-arabic", label: "Arabic font" },
  ];

  const REGISTRY = [
    {
      id: "general.openAtLaunch",
      category: "general",
      section: "Startup",
      type: "toggle",
      default: true,
      label: "Open the dashboard at launch",
      description:
        "Off keeps Ocean in the menu bar until you open it from the icon or the shortcut.",
      keywords: ["start", "launch", "hidden", "menu bar"],
    },
    {
      id: "general.dockIcon",
      category: "general",
      section: "Startup",
      type: "toggle",
      default: true,
      label: "Show the Dock icon",
      description: "Off makes Ocean a menu bar only app.",
      keywords: ["dock", "menu bar only"],
      platform: ["macos"],
    },
    {
      id: "appearance.theme",
      category: "appearance",
      section: "Theme",
      type: "choice",
      default: "auto",
      options: [
        { value: "auto", label: "Auto (follows macOS)" },
        { value: "dark", label: "Dark" },
        { value: "paper", label: "Paper" },
        { value: "contrast", label: "High contrast" },
      ],
      label: "Theme",
      description:
        "The base look. Colour overrides below are layered on top of it.",
      keywords: ["dark", "light", "paper", "contrast", "colour", "color"],
    },
    {
      id: "appearance.tokens",
      category: "appearance",
      section: "Theme",
      type: "tokens",
      default: {},
      label: "Custom colours",
      description:
        "Override any colour. The meter shows the contrast ratio; below 4.5 it warns but never blocks.",
      keywords: [
        "colour",
        "color",
        "custom theme",
        "accent",
        "contrast",
        "wcag",
      ],
    },
    {
      id: "appearance.textSize",
      category: "appearance",
      section: "Text",
      type: "number",
      default: 100,
      min: 80,
      max: 150,
      step: 5,
      unit: "%",
      label: "Text and interface size",
      description: "Scales the whole dashboard.",
      keywords: ["zoom", "larger", "font size", "accessibility"],
    },
    ...FONT_ROLES.map((r) => ({
      id: `appearance.font.${r.id}`,
      category: "appearance",
      section: "Fonts",
      type: "text",
      default: "",
      max: 120,
      placeholder: "shipped font",
      label: r.label,
      description:
        "A font family name. Empty keeps the shipped font; it is always the fallback.",
      keywords: ["font", "typeface", r.id],
    })),
    {
      id: "appearance.reduceMotion",
      category: "appearance",
      section: "Motion",
      type: "toggle",
      default: false,
      label: "Reduce motion",
      description: "Turns off the dashboard's animations.",
      keywords: ["animation", "accessibility"],
    },
    {
      id: "appearance.snippets",
      category: "appearance",
      section: "Custom CSS",
      type: "snippets",
      default: [],
      label: "CSS snippets",
      description:
        "Files in the snippets folder. Each one has its own switch. They change looks only: the page has no network and no token.",
      keywords: ["css", "snippet", "style", "theme"],
    },
  ];

  const byId = Object.fromEntries(REGISTRY.map((d) => [d.id, d]));
  const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

  const clone = (v) => JSON.parse(JSON.stringify(v));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // Returns a clean value for the definition, or undefined when `raw` is not acceptable.
  function coerce(def, raw) {
    switch (def.type) {
      case "toggle":
        return typeof raw === "boolean" ? raw : undefined;
      case "choice":
        return def.options.some((o) => o.value === raw) ? raw : undefined;
      case "number": {
        if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
        return Math.min(def.max, Math.max(def.min, Math.round(raw)));
      }
      case "text":
        return typeof raw === "string"
          ? [...raw]
              .filter((c) => c.charCodeAt(0) > 31)
              .join("")
              .slice(0, def.max ?? 200)
          : undefined;
      case "tokens": {
        if (!raw || typeof raw !== "object" || Array.isArray(raw))
          return undefined;
        const out = {};
        for (const t of TOKENS) {
          const v = raw[t.id];
          if (typeof v === "string" && HEX.test(v)) out[t.id] = v.toLowerCase();
        }
        return out;
      }
      case "snippets": {
        if (!Array.isArray(raw)) return undefined;
        return [
          ...new Set(
            raw.filter(
              (n) =>
                typeof n === "string" && n.endsWith(".css") && n.length <= 100,
            ),
          ),
        ].slice(0, 50);
      }
      default:
        return undefined;
    }
  }

  const settingValue = (values, id) => {
    const def = byId[id];
    const v = id in values ? coerce(def, values[id]) : undefined;
    return v === undefined ? clone(def.default) : v;
  };
  const isChanged = (values, id) =>
    !same(settingValue(values, id), byId[id].default);

  // Keeps only known ids with acceptable values and stores only the ones that differ from the
  // default. Returns { values, dropped } where dropped counts what was thrown away.
  function sanitize(raw) {
    const values = {};
    let dropped = 0;
    for (const [id, v] of Object.entries(raw || {})) {
      const def = byId[id];
      const clean = def ? coerce(def, v) : undefined;
      if (clean === undefined) dropped += 1;
      else if (!same(clean, def.default)) values[id] = clean;
    }
    return { values, dropped };
  }

  // Export file text and the reverse. No secret can be in here: only registry ids are kept.
  const exportText = (values) =>
    JSON.stringify({ schema: 1, values: sanitize(values).values }, null, 2);

  function parseImport(text) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { error: "That file is not valid JSON." };
    }
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.values !== "object"
    )
      return { error: "That file is not an Ocean Companion settings export." };
    if (parsed.schema !== 1)
      return {
        error: `Unsupported settings schema: ${String(parsed.schema)}.`,
      };
    return sanitize(parsed.values);
  }

  // ---- search: label, description, keywords and section, all words must match ----
  function search(
    query,
    values,
    { changedOnly = false, category = null } = {},
  ) {
    const words = String(query || "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    return REGISTRY.filter((d) => {
      if (category && !words.length && d.category !== category) return false;
      if (changedOnly && !isChanged(values, d.id)) return false;
      const hay = [d.label, d.description, d.section, ...(d.keywords || [])]
        .join(" ")
        .toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }

  // ---- contrast: the WCAG 2 formula, same as design contrast-themes.md ----
  function parseHex(hex) {
    if (typeof hex !== "string" || !HEX.test(hex)) return null;
    let h = hex.slice(1);
    if (h.length === 3) h = [...h].map((c) => c + c).join("");
    return [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16));
  }
  function luminance(rgb) {
    const [r, g, b] = rgb.map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  function contrast(fg, bg) {
    const a = parseHex(fg);
    const b = parseHex(bg);
    if (!a || !b) return null;
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  }

  // ---- layers: what goes on the host element, as plain data ----
  // base = the active built-in theme's resolved colours ({tokenId: hex}); the user's overrides
  // win. Returns { vars } for the host element's style.
  function layerVars(values, shippedFonts = {}) {
    const vars = {};
    const tokens = settingValue(values, "appearance.tokens");
    for (const t of TOKENS) if (tokens[t.id]) vars[t.css] = tokens[t.id];
    for (const r of FONT_ROLES) {
      const name = settingValue(values, `appearance.font.${r.id}`).trim();
      if (!name) continue;
      const first = /[,"']/.test(name) ? name : `"${name}"`;
      const fallback = shippedFonts[r.id];
      vars[r.css] = fallback ? `${first}, ${fallback}` : first;
    }
    if (settingValue(values, "appearance.reduceMotion")) {
      for (const k of ["fast", "base", "slow", "loop-pulse", "loop-rotate"])
        vars[`--motion-duration-${k}`] = "0ms";
    }
    return vars;
  }

  const api = {
    CATEGORIES,
    TOKENS,
    PAIRS,
    FONT_ROLES,
    REGISTRY,
    byId,
    coerce,
    settingValue,
    isChanged,
    sanitize,
    exportText,
    parseImport,
    search,
    contrast,
    layerVars,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.OceanSettings = api;
})();
