// Settings core: the registry, validation, and the pure parts of the theme layers. No DOM and
// no Tauri here, so it runs under Node for tests. Every setting is one registry entry; the
// panel, search, reset and import/export are generated from it.
(() => {
  const Shortcuts =
    typeof module !== "undefined" && module.exports
      ? require("./shortcuts-core.js")
      : globalThis.OceanShortcuts;

  const CATEGORIES = [
    { id: "general", label: "General" },
    { id: "appearance", label: "Appearance" },
    { id: "shortcuts", label: "Shortcuts" },
    { id: "presence", label: "The eye" },
    { id: "approvals", label: "Approvals" },
    { id: "voice", label: "Voice" },
    { id: "ai", label: "AI" },
    { id: "tools", label: "AI tools" },
    { id: "memory", label: "Memory" },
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

  const hide = (def) => ({ hidden: true, ...def });
  const REGISTRY = [
    {
      id: "general.language",
      category: "general",
      section: "Language",
      type: "choice",
      default: "en",
      options: [
        { value: "en", label: "English" },
        { value: "ar", label: "العربية" },
      ],
      label: "Language",
      description:
        "The language of Settings and the setup flow. Arabic also mirrors the layout right to left.",
      keywords: ["arabic", "english", "rtl", "language", "عربي"],
    },
    {
      id: "general.setup",
      category: "general",
      section: "Setup",
      type: "action",
      action: "onboarding",
      default: null,
      button: "Run setup again",
      label: "Setup",
      description:
        "Walk through the first-run choices again: look, the eye, approvals and start on login.",
      keywords: ["onboarding", "first run", "welcome", "wizard"],
    },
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
      id: "general.startOnLogin",
      category: "general",
      section: "Startup",
      type: "toggle",
      default: false,
      label: "Start Ocean when you log in",
      description:
        "Adds a login item so Ocean is in the menu bar after you sign in.",
      keywords: ["login", "autostart", "boot", "launch agent"],
      platform: ["macos"],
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
      id: "general.checkUpdates",
      category: "general",
      section: "Updates",
      type: "toggle",
      default: true,
      label: "Check for updates",
      description:
        "Looks for a new version on launch and once a day. Nothing installs until you choose it in the menu bar.",
      keywords: ["update", "upgrade", "version", "release"],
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
      id: "appearance.letterCase",
      category: "appearance",
      section: "Theme",
      type: "choice",
      default: "sentence",
      options: [
        { value: "upper", label: "UPPERCASE" },
        { value: "sentence", label: "Sentence case" },
      ],
      label: "Dashboard labels",
      description:
        "Capitals, or normal sentence case. Task titles and your own text never change.",
      keywords: ["case", "uppercase", "lowercase", "capitals", "letters"],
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
    // The eye (S7, plan section 5). Rust acts on mode, size, corner and full screen; the eye's
    // page acts on the rest.
    {
      id: "presence.mode",
      category: "presence",
      section: "Where",
      type: "choice",
      default: "menubar",
      options: [
        { value: "off", label: "Off" },
        { value: "menubar", label: "Menu bar" },
        { value: "floating", label: "Floating eye" },
        { value: "bubbles", label: "Floating eye with bubbles" },
      ],
      label: "Eye",
      description:
        "Where the eye lives. The floating eye stays on top of every app; drag it anywhere, it sticks to the nearest edge.",
      keywords: ["eye", "presence", "floating", "widget"],
    },
    {
      id: "presence.size",
      category: "presence",
      section: "Where",
      type: "choice",
      default: "medium",
      options: [
        { value: "small", label: "Small" },
        { value: "medium", label: "Medium" },
        { value: "large", label: "Large" },
      ],
      label: "Eye size",
      description: "",
      keywords: ["eye", "size"],
    },
    {
      id: "presence.corner",
      category: "presence",
      section: "Where",
      type: "choice",
      default: "bottom-right",
      options: [
        { value: "top-left", label: "Top left" },
        { value: "top-right", label: "Top right" },
        { value: "bottom-left", label: "Bottom left" },
        { value: "bottom-right", label: "Bottom right" },
      ],
      label: "Screen corner",
      description:
        "Where the eye starts. Choosing a corner moves it back there.",
      keywords: ["eye", "corner", "position"],
    },
    {
      id: "presence.opacity",
      category: "presence",
      section: "Where",
      type: "number",
      default: 100,
      min: 30,
      max: 100,
      step: 5,
      unit: "%",
      label: "Opacity while idle",
      description: "The eye is always fully visible when something needs you.",
      keywords: ["eye", "transparent", "opacity"],
    },
    {
      id: "presence.hideInFullscreen",
      category: "presence",
      section: "Where",
      type: "toggle",
      default: true,
      label: "Hide in full-screen apps",
      description: "Off shows the eye over full-screen apps and videos too.",
      keywords: ["eye", "full screen", "fullscreen"],
      platform: ["macos"],
    },
    {
      id: "presence.hideWhenIdle",
      category: "presence",
      section: "Where",
      type: "toggle",
      default: false,
      label: "Hide while idle",
      description:
        "The eye appears when something happens (a run, an item, an error) and goes away when all is quiet.",
      keywords: ["eye", "hide", "idle"],
    },
    {
      id: "presence.bubbleNeedsYou",
      category: "presence",
      section: "Bubbles",
      type: "toggle",
      default: true,
      label: "Speak when something needs you",
      description: "",
      keywords: ["bubble", "speak", "queue"],
    },
    {
      id: "presence.bubbleRuns",
      category: "presence",
      section: "Bubbles",
      type: "toggle",
      default: false,
      label: "Speak when a run finishes",
      description: "",
      keywords: ["bubble", "speak", "run"],
    },
    {
      id: "presence.bubbleErrors",
      category: "presence",
      section: "Bubbles",
      type: "toggle",
      default: true,
      label: "Speak about errors",
      description: "A failed run, or the Ocean service going away.",
      keywords: ["bubble", "speak", "error"],
    },
    {
      id: "presence.bubbleGap",
      category: "presence",
      section: "Bubbles",
      type: "number",
      default: 60,
      min: 0,
      max: 600,
      step: 10,
      unit: " s",
      label: "At most one bubble every",
      description:
        "Errors always speak. Bubbles also keep the quiet hours set under Approvals.",
      keywords: ["bubble", "rate", "often"],
    },
    // The desktop widget (T-350): a window behind the apps, on the desktop. Rust acts on both.
    {
      id: "widget.enabled",
      category: "presence",
      section: "Desktop widget",
      type: "toggle",
      default: false,
      label: "Desktop widget",
      description:
        "A small panel on the desktop, behind your windows, with what needs you, what is running and what is next. Drag it where you want it.",
      keywords: ["widget", "desktop", "panel", "queue"],
      platform: ["macos"],
    },
    {
      id: "widget.size",
      category: "presence",
      section: "Desktop widget",
      type: "choice",
      default: "medium",
      options: [
        { value: "small", label: "Small" },
        { value: "medium", label: "Medium" },
        { value: "large", label: "Large" },
      ],
      label: "Widget size",
      description: "Small shows the count. Large lists the next three items.",
      keywords: ["widget", "size"],
      platform: ["macos"],
    },
    {
      id: "approvals.card",
      category: "approvals",
      section: "When something needs you",
      type: "toggle",
      default: true,
      label: "Approval card",
      description:
        "A small card in the top-right corner, over other apps, with Approve and Reject.",
      keywords: ["approve", "reject", "card", "queue"],
    },
    {
      id: "approvals.banner",
      category: "approvals",
      type: "toggle",
      default: false,
      label: "Notification banner",
      description:
        "Used when the card is off. The banner only says to open Ocean; it has no buttons yet.",
      keywords: ["notification", "banner"],
    },
    {
      id: "approvals.quiet",
      category: "approvals",
      section: "Quiet hours",
      type: "toggle",
      default: false,
      label: "Quiet hours",
      description:
        "Nothing pops up between these times. Items still wait on the dashboard.",
      keywords: ["quiet", "do not disturb", "night"],
    },
    {
      id: "approvals.quietFrom",
      category: "approvals",
      type: "time",
      default: "22:00",
      label: "Quiet from",
      description: "Start of quiet hours.",
      keywords: ["quiet"],
    },
    {
      id: "approvals.quietTo",
      category: "approvals",
      type: "time",
      default: "07:00",
      label: "Quiet until",
      description: "End of quiet hours.",
      keywords: ["quiet"],
    },
    {
      id: "approvals.confirm",
      category: "approvals",
      section: "Approving",
      type: "choice",
      default: "risky",
      options: [
        { value: "never", label: "Never" },
        { value: "risky", label: "Risky ones only" },
        { value: "always", label: "Always" },
      ],
      label: "Confirm before approving",
      description:
        "Risky means it cannot be undone, moves money, has a new recipient or low confidence. Confirming means holding Approve for a second.",
      keywords: ["confirm", "hold", "risky"],
    },
    {
      id: "voice.speak",
      category: "voice",
      section: "The eye's voice",
      type: "toggle",
      default: false,
      label: "The eye speaks",
      description:
        "The eye says its bubbles aloud with this Mac's own voices. Nothing is downloaded or sent. A line with Arabic and English is read by both voices in turn.",
      keywords: ["voice", "speak", "speech", "talk", "say", "read aloud"],
    },
    {
      id: "voice.voiceArabic",
      category: "voice",
      section: "The eye's voice",
      type: "systemvoice",
      lang: "ar",
      default: "Majed",
      label: "Arabic voice",
      description:
        "The Mac's Arabic voices speak Modern Standard Arabic; an Iraqi voice comes later as a pack.",
      keywords: ["arabic", "voice", "majed", "iraqi"],
    },
    {
      id: "voice.voiceEnglish",
      category: "voice",
      section: "The eye's voice",
      type: "systemvoice",
      lang: "en",
      default: "Samantha",
      label: "English voice",
      description: "",
      keywords: ["english", "voice", "samantha"],
    },
    {
      id: "voice.rate",
      category: "voice",
      section: "The eye's voice",
      type: "number",
      default: 100,
      min: 50,
      max: 200,
      step: 10,
      unit: " %",
      label: "Speed",
      description: "",
      keywords: ["speed", "rate", "fast", "slow"],
    },
    {
      id: "voice.volume",
      category: "voice",
      section: "The eye's voice",
      type: "number",
      default: 100,
      min: 10,
      max: 100,
      step: 10,
      unit: " %",
      label: "Volume",
      description: "Of the Mac's own volume.",
      keywords: ["volume", "loud", "quiet"],
    },
    {
      id: "voice.speakTest",
      category: "voice",
      section: "The eye's voice",
      type: "action",
      action: "speakTest",
      default: null,
      button: "Say something",
      label: "Try the voice",
      description: "Works even while speaking is off.",
      keywords: ["test", "try", "voice", "speak"],
    },
    {
      id: "voice.listen",
      category: "voice",
      section: "Listening",
      type: "toggle",
      default: false,
      label: "The eye listens",
      description:
        "Hold the talk keys and speak. Speech is turned into text on this Mac; the audio stays in memory and is never saved or sent. macOS asks for the microphone the first time.",
      keywords: ["voice", "microphone", "speech", "talk", "listen", "whisper"],
    },
    {
      id: "voice.wake",
      category: "voice",
      section: "Listening",
      type: "toggle",
      default: false,
      label: "Wake word: say Ocean",
      description:
        "Say Ocean (or أوشن) and then your request, no keys. The microphone stays open while this is on, so macOS shows its orange dot. The audio is checked on this Mac only, is not saved and is not sent. Needs The eye listens on.",
      keywords: ["wake", "word", "name", "hands free", "ocean", "hey"],
    },
    {
      id: "voice.session",
      category: "voice",
      section: "Listening",
      type: "toggle",
      default: true,
      label: "Keep listening after an answer",
      description:
        "After you ask once (keys or the wake word), the eye listens for your next sentence without keys, and a spoken yes runs a safe action it offered. Say thanks or خلصنا to finish, or stay quiet for 20 seconds. The microphone dot shows while it listens.",
      keywords: [
        "session",
        "conversation",
        "hands free",
        "continuous",
        "yes",
        "approve",
      ],
    },
    {
      id: "voice.reply",
      category: "voice",
      section: "Listening",
      type: "choice",
      default: "talk",
      options: [
        { value: "talk", label: "Answer right away" },
        { value: "review", label: "Let me check the text first" },
      ],
      label: "When you stop talking",
      description:
        "Right away: Ocean answers aloud beside the eye, and anything that would change something still waits for your approval. Check first: the text opens in the summon bar.",
      keywords: ["talk", "conversation", "answer", "reply", "direct"],
    },
    {
      id: "voice.language",
      category: "voice",
      section: "Listening",
      type: "choice",
      default: "auto",
      options: [
        { value: "auto", label: "Auto" },
        { value: "ar", label: "Arabic" },
        { value: "en", label: "English" },
      ],
      label: "Language",
      description:
        "Auto hears which language you spoke and picks the pack for it. Choosing one skips that step and is a little faster.",
      keywords: ["language", "arabic", "english", "iraqi"],
    },
    {
      id: "voice.packArabic",
      category: "voice",
      section: "Listening",
      type: "choice",
      default: "dialect",
      options: [
        { value: "dialect", label: "Iraqi dialect" },
        { value: "turbo", label: "Turbo" },
        { value: "small", label: "Small" },
      ],
      label: "Pack for Arabic",
      description:
        "Measured on your voice: the Iraqi dialect pack makes the fewest mistakes in Arabic.",
      keywords: ["arabic", "iraqi", "dialect", "model", "pack"],
    },
    {
      id: "voice.packEnglish",
      category: "voice",
      section: "Listening",
      type: "choice",
      default: "turbo",
      options: [
        { value: "turbo", label: "Turbo" },
        { value: "small", label: "Small" },
      ],
      label: "Pack for English",
      description:
        "The Iraqi dialect pack writes English in Arabic letters, so English uses another pack.",
      keywords: ["english", "model", "pack"],
    },
    {
      id: "voice.packs",
      category: "voice",
      section: "Voice packs",
      type: "voicepacks",
      default: null,
      label: "Installed packs",
      description:
        "Packs are downloaded only when you press Download; the size and source are shown first. Delete frees the space.",
      keywords: ["download", "pack", "model", "delete", "whisper", "test"],
    },
    // The AI switch (T-348 S2). Off: the app sends no call that needs a model (talk, agents, the
    // provider test). The queue, approvals and everything else keep working.
    {
      id: "ai.enabled",
      category: "ai",
      section: "Connection",
      type: "toggle",
      default: true,
      label: "Connect to AI",
      description:
        "Off stops Ocean from using any model: talking, typed requests and agent runs. Approving and rejecting what already waits still works.",
      keywords: [
        "ai",
        "connect",
        "enable",
        "disable",
        "off",
        "switch",
        "model",
      ],
    },
    // Which model answers when you talk to Ocean (T-348 S1). The choice and the keys live with
    // the Ocean service; this entry only shows and sets it, so it stores nothing here.
    {
      id: "ai.provider",
      category: "ai",
      section: "Who answers",
      type: "aiprovider",
      default: null,
      local: true,
      label: "AI provider",
      description:
        "The model that answers when you talk to Ocean. Ocean keeps any key on its own side; this app never sees one.",
      keywords: [
        "ai",
        "provider",
        "model",
        "claude",
        "codex",
        "deepseek",
        "openrouter",
        "connect",
      ],
    },
    // AI tools (T-349). The three lists live in the Ocean service; only the confirmation is
    // the app's own setting.
    {
      id: "tools.confirm",
      category: "tools",
      section: "Clients",
      type: "toggle",
      default: true,
      label: "Confirm before changing a tool's settings",
      description:
        "Connecting or disconnecting edits that tool's own files. On shows what changes first.",
      keywords: ["confirm", "preview", "client", "config"],
    },
    {
      id: "tools.clients",
      category: "tools",
      section: "Clients",
      type: "aiclients",
      default: null,
      local: true,
      label: "AI clients",
      description:
        "Connect or disconnect Ocean in each tool. This does not start or stop the tool itself.",
      keywords: [
        "claude",
        "codex",
        "cursor",
        "gemini",
        "client",
        "mcp",
        "gateway",
      ],
    },
    {
      id: "tools.connectors",
      category: "tools",
      section: "Connectors",
      type: "aiconnectors",
      default: null,
      local: true,
      label: "Connectors and servers",
      description: "Outside apps and MCP servers Ocean knows about.",
      keywords: ["composio", "mcp", "server", "sign in", "connector"],
    },
    {
      id: "tools.skills",
      category: "tools",
      section: "Skills",
      type: "aiskills",
      default: null,
      local: true,
      label: "Skills and lessons",
      description:
        "Lessons Ocean noticed wait here for your yes or no. Skills show which profiles use them.",
      keywords: ["skill", "lesson", "review", "profile"],
    },
    // What Ocean remembers (T-352). The records live in the Ocean service's workspace.
    {
      id: "memory.records",
      category: "memory",
      section: "Memory",
      type: "memory",
      default: null,
      local: true,
      label: "What Ocean remembers",
      description:
        "Read, correct or forget a record. A forgotten one can be put back.",
      keywords: ["memory", "remember", "forget", "record", "fact"],
    },
    // First-run state. Local to this Mac: never exported, never replaced by an import or a reset.
    hide({
      id: "onboarding.step",
      category: "onboarding",
      type: "number",
      default: 0,
      min: 0,
      max: 20,
      step: 1,
      local: true,
      label: "Setup step",
      description: "",
      keywords: [],
    }),
    hide({
      id: "onboarding.version",
      category: "onboarding",
      type: "number",
      default: 0,
      min: 0,
      max: 1000,
      step: 1,
      local: true,
      label: "Setup version",
      description: "",
      keywords: [],
    }),
    hide({
      id: "onboarding.preset",
      category: "onboarding",
      type: "choice",
      default: "none",
      options: [
        { value: "none", label: "None" },
        { value: "minimal", label: "Minimal" },
        { value: "balanced", label: "Balanced" },
        { value: "everything", label: "Everything" },
      ],
      local: true,
      label: "Setup preset",
      description: "",
      keywords: [],
    }),
    // One entry per command. Commands whose slice has not landed stay hidden.
    ...Shortcuts.COMMANDS.map((c) => {
      const def = {
        id: `shortcuts.${c.id}`,
        category: "shortcuts",
        section:
          c.scope === "global" ? "Anywhere on the Mac" : "In the dashboard",
        type: "shortcut",
        scope: c.scope,
        default: c.default,
        label: c.label,
        description: c.description,
        keywords: ["shortcut", "hotkey", "keys", "keyboard", "اختصار"],
      };
      return c.ships ? def : hide(def);
    }),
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
      case "time":
        return typeof raw === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw)
          ? raw
          : undefined;
      case "action":
        return undefined; // a button, never a stored value
      case "shortcut": {
        // "" turns the command off. Anything else must be a usable binding.
        const clean = Shortcuts.normalize(raw);
        return clean !== undefined && !Shortcuts.problem(clean)
          ? clean
          : undefined;
      }
      case "systemvoice":
        // A name from `say -v ?`, such as "Eddy (English (US))".
        return typeof raw === "string" &&
          /^[\p{L}\p{N} ()._'-]{1,64}$/u.test(raw)
          ? raw
          : undefined;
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

  // Settings that belong to this Mac (first-run state) are not part of an export, an import or
  // a reset.
  const isLocal = (id) => byId[id]?.local === true;
  const portable = (values) =>
    Object.fromEntries(Object.entries(values).filter(([id]) => !isLocal(id)));
  const localOnly = (values) =>
    Object.fromEntries(Object.entries(values).filter(([id]) => isLocal(id)));

  // Export file text and the reverse. No secret can be in here: only registry ids are kept.
  const exportText = (values) =>
    JSON.stringify(
      { schema: 1, values: portable(sanitize(values).values) },
      null,
      2,
    );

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
    const clean = sanitize(parsed.values);
    return { values: portable(clean.values), dropped: clean.dropped };
  }

  // ---- search: label, description, keywords and section, all words must match ----
  function search(
    query,
    values,
    { changedOnly = false, category = null, translate = null } = {},
  ) {
    const words = String(query || "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    return REGISTRY.filter((d) => {
      if (d.hidden) return false;
      if (category && !words.length && d.category !== category) return false;
      if (changedOnly && !isChanged(values, d.id)) return false;
      // A translated UI also matches what the user reads, besides the English the keywords use.
      const parts = [d.label, d.description, d.section];
      const hay = [
        ...parts,
        ...(translate ? parts.map(translate) : []),
        ...(d.keywords || []),
      ]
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

  // A command's binding, or "" when it is off.
  const bindingOf = (values, command) =>
    settingValue(values, `shortcuts.${command}`);

  const api = {
    Shortcuts,
    bindingOf,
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
    isLocal,
    portable,
    localOnly,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.OceanSettings = api;
})();
