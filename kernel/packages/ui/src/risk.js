// The risk signals of a queue item, in one place: the dashboard's NEEDS YOU card and the
// Companion's approval card, eye popover and confirm rule all read this table.
// No DOM: runs in Obsidian, in the app and under Node. Outside the Obsidian plugin it sets
// globalThis.OceanRisk; inside it, obsidian.js sets module.exports last and wins.
const OceanRisk = (() => {
  const LOW_CONFIDENCE = 0.7;
  // bad(action) -> true when the signal counts against the item.
  //   ok / flag: the dashboard tag when the signal is clear / when it counts
  //   risk:      the Companion's line (an English source string for i18n)
  const SIGNALS = [
    {
      key: "reversible",
      bad: (a) => !a.reversible,
      ok: () => "REVERSIBLE",
      flag: () => "IRREVERSIBLE",
      risk: "Cannot be undone",
    },
    {
      key: "money",
      bad: (a) => !!a.money,
      ok: () => "NO MONEY",
      flag: () => "MONEY",
      risk: "Moves money",
    },
    {
      key: "recipient",
      bad: (a) => !!a.newRecipient,
      ok: () => "KNOWN RECIPIENT",
      flag: () => "NEW RECIPIENT",
      risk: "New recipient",
    },
    {
      key: "confidence",
      bad: (a) => (a.confidence ?? 1) < LOW_CONFIDENCE,
      ok: (a) => `CONF ${(a.confidence ?? 0).toFixed(2)}`,
      flag: (a) => `CONF ${(a.confidence ?? 0).toFixed(2)}`,
      risk: "Low confidence",
    },
  ];

  const actionOf = (item) => item?.action ?? {};

  // Every signal with its dashboard tag: [{ key, bad, label }].
  function signals(item) {
    const a = actionOf(item);
    return SIGNALS.map((s) => {
      const bad = s.bad(a);
      return { key: s.key, bad, label: bad ? s.flag(a) : s.ok(a) };
    });
  }

  // The Companion's lines for the signals that count against the item.
  function risks(item) {
    const a = actionOf(item);
    return SIGNALS.filter((s) => s.bad(a)).map((s) => s.risk);
  }

  return { LOW_CONFIDENCE, SIGNALS, signals, risks };
})();
if (typeof module !== "undefined" && module.exports) module.exports = OceanRisk;
else globalThis.OceanRisk = OceanRisk;
