// Shortcuts core: the command list, binding strings, validation and the conflict layers. No DOM
// and no Tauri here, so it runs under Node for tests.
//
// A binding is a string the Rust side parses as it is: modifiers in a fixed order, then one key
// named by its KeyboardEvent.code, joined with "+", e.g. "Control+Alt+KeyO". "" means disabled.
(() => {
  const MODS = ["Control", "Alt", "Shift", "Command"];
  const ALIASES = {
    control: "Control",
    ctrl: "Control",
    alt: "Alt",
    option: "Alt",
    shift: "Shift",
    command: "Command",
    cmd: "Command",
    meta: "Command",
    super: "Command",
  };

  // Keys a binding may use. Media keys, Fn, Escape and Backspace (the recorder's own keys) are out.
  const KEYS = new Set([
    ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((c) => `Key${c}`),
    ..."0123456789".split("").map((d) => `Digit${d}`),
    ...Array.from({ length: 20 }, (_, i) => `F${i + 1}`),
    "Space",
    "Enter",
    "Tab",
    "Delete",
    "Home",
    "End",
    "PageUp",
    "PageDown",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Minus",
    "Equal",
    "BracketLeft",
    "BracketRight",
    "Backslash",
    "Semicolon",
    "Quote",
    "Comma",
    "Period",
    "Slash",
    "Backquote",
  ]);

  // Every command. `ships: false` keeps it out of the panel until its slice lands; its default is
  // already reserved here so the conflict check sees it then.
  const COMMANDS = [
    {
      id: "toggleDashboard",
      scope: "global",
      default: "Control+Alt+KeyO",
      ships: true,
      label: "Show or hide the dashboard",
      description:
        "Brings the dashboard to the front, or hides it when it is already in front.",
    },
    {
      id: "summon",
      scope: "global",
      default: "Control+Alt+KeyK",
      ships: true,
      label: "Open the summon bar",
      description:
        "Ask Ocean from any app. It tells you which profile would run, and runs only when you press Run.",
    },
    {
      id: "pushToTalk",
      scope: "global",
      default: "Control+Alt+KeyV",
      ships: true,
      hold: true,
      label: "Hold to talk",
      description:
        "Hold the keys and speak, let go to stop. What you said opens in the summon bar to check before it is sent. Needs The eye listens on.",
    },
    {
      id: "eye",
      scope: "global",
      default: "",
      ships: false,
      label: "Show or hide the eye",
      description: "",
    },
    {
      id: "nextApproval",
      scope: "global",
      default: "",
      ships: true,
      label: "Focus the next approval",
      description:
        "Brings up the approval card with the keys on it, even when it was closed.",
    },
    {
      id: "approve",
      scope: "global",
      default: "",
      ships: false,
      label: "Approve the focused card",
      description: "",
    },
    {
      id: "reject",
      scope: "global",
      default: "",
      ships: false,
      label: "Reject the focused card",
      description: "",
    },
    {
      id: "pause",
      scope: "global",
      default: "",
      ships: false,
      label: "Pause or resume Ocean",
      description: "",
    },
    {
      id: "openSettings",
      scope: "window",
      default: "Command+Comma",
      ships: true,
      label: "Open Settings",
      description: "Opens or closes this Settings panel.",
    },
    {
      id: "cycleTheme",
      scope: "window",
      default: "",
      ships: true,
      label: "Next theme",
      description: "Steps through auto, dark, paper and contrast.",
    },
    {
      id: "customize",
      scope: "window",
      default: "",
      ships: true,
      label: "Customize the layout",
      description: "Opens the layout editor: move, resize and hide panels.",
    },
    {
      id: "palette",
      scope: "window",
      default: "Command+KeyK",
      ships: false,
      label: "Command palette",
      description: "",
    },
    {
      id: "switchView",
      scope: "window",
      default: "",
      ships: false,
      label: "Switch dashboard view",
      description: "",
    },
    {
      id: "search",
      scope: "window",
      default: "",
      ships: false,
      label: "Search",
      description: "",
    },
  ];

  // Known macOS shortcuts: a binding that matches one is allowed, with a warning.
  const SYSTEM = {
    "Command+Space": "Spotlight",
    "Control+Space": "Previous input source",
    "Control+Alt+Space": "Next input source",
    "Command+Tab": "App switcher",
    "Command+Backquote": "Next window of the app",
    "Control+Command+KeyQ": "Lock screen",
    "Control+Command+Space": "Emoji and symbols",
    "Command+Shift+Digit3": "Screenshot",
    "Command+Shift+Digit4": "Screenshot of a part",
    "Command+Shift+Digit5": "Screenshot options",
    "Control+ArrowUp": "Mission Control",
    "Control+ArrowDown": "App windows",
    "Control+ArrowLeft": "Space to the left",
    "Control+ArrowRight": "Space to the right",
    "Command+KeyQ": "Quit",
    "Command+KeyW": "Close window",
    "Command+KeyH": "Hide",
    "Command+KeyM": "Minimize",
    "Command+KeyC": "Copy",
    "Command+KeyV": "Paste",
    "Command+KeyX": "Cut",
    "Command+KeyZ": "Undo",
    "Command+KeyA": "Select all",
    "Command+Alt+KeyD": "Show or hide the Dock",
  };

  // Returns the canonical binding, "" for disabled, or undefined when it is not a binding.
  function normalize(raw) {
    if (raw === "") return "";
    if (typeof raw !== "string" || raw.length > 60) return undefined;
    const parts = raw.split("+").map((p) => p.trim());
    const key = parts.pop();
    const mods = new Set();
    for (const p of parts) {
      const m = ALIASES[p.toLowerCase()];
      if (!m || mods.has(m)) return undefined;
      mods.add(m);
    }
    if (!KEYS.has(key)) return undefined;
    return [...MODS.filter((m) => mods.has(m)), key].join("+");
  }

  // Shift alone is not enough: Shift+A is a capital letter, not a command.
  const hasModifier = (binding) =>
    ["Control", "Alt", "Command"].some((m) => binding.split("+").includes(m));

  // Why a binding cannot be used, or null. "" (disabled) is always fine.
  function problem(binding) {
    if (binding === "") return null;
    const clean = normalize(binding);
    if (clean === undefined) return "Not a key Ocean can use";
    if (!hasModifier(clean))
      return "Add Control, Option or Command to the keys";
    return null;
  }

  // A key press to a binding. null for a lone modifier (still recording).
  function fromEvent(e) {
    if (!KEYS.has(e.code)) return null;
    const mods = [];
    if (e.ctrlKey) mods.push("Control");
    if (e.altKey) mods.push("Alt");
    if (e.shiftKey) mods.push("Shift");
    if (e.metaKey) mods.push("Command");
    return [...mods, e.code].join("+");
  }

  const SYMBOLS = { Control: "⌃", Alt: "⌥", Shift: "⇧", Command: "⌘" };
  const KEY_NAMES = {
    Space: "Space",
    Enter: "↩",
    Tab: "⇥",
    Delete: "⌦",
    ArrowUp: "↑",
    ArrowDown: "↓",
    ArrowLeft: "←",
    ArrowRight: "→",
    PageUp: "⇞",
    PageDown: "⇟",
    Home: "↖",
    End: "↘",
    Minus: "-",
    Equal: "=",
    BracketLeft: "[",
    BracketRight: "]",
    Backslash: "\\",
    Semicolon: ";",
    Quote: "'",
    Comma: ",",
    Period: ".",
    Slash: "/",
    Backquote: "`",
  };
  // "Control+Alt+KeyO" -> "⌃⌥O". The keys are physical, so the label shows the Latin key cap.
  function label(binding) {
    if (!binding) return "";
    const parts = binding.split("+");
    const key = parts.pop();
    const cap = KEY_NAMES[key] ?? key.replace(/^Key/, "").replace(/^Digit/, "");
    return parts.map((m) => SYMBOLS[m] ?? m).join("") + cap;
  }

  const systemName = (binding) => SYSTEM[binding] ?? null;

  // Other shipped commands bound to the same keys. `bindingFor(id)` gives a command's binding.
  function conflicts(id, binding, bindingFor) {
    if (!binding) return [];
    return COMMANDS.filter(
      (c) => c.ships && c.id !== id && bindingFor(c.id) === binding,
    ).map((c) => c.id);
  }

  // Two in-window commands may share keys (both run). A global one never shares: the system
  // gives the keys to one registration only.
  const canKeepBoth = (a, b) =>
    byId[a]?.scope === "window" && byId[b]?.scope === "window";

  const byId = Object.fromEntries(COMMANDS.map((c) => [c.id, c]));

  const api = {
    MODS,
    COMMANDS,
    SYSTEM,
    byId,
    normalize,
    problem,
    fromEvent,
    label,
    systemName,
    conflicts,
    canKeepBoth,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.OceanShortcuts = api;
})();
