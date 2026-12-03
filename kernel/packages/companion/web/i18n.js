// UI language. Strings are keyed by their English text, so a missing translation shows English
// and never a blank or a key. `T("Hello {0}", name)` fills {0}, {1}... after translating.
// The Arabic table is in strings-ar.js; tests/i18n.test.mjs checks every UI string has an entry.
(() => {
  const AR =
    typeof module !== "undefined" && module.exports
      ? require("./strings-ar.js")
      : globalThis.OceanStringsAr;
  const TABLES = { ar: AR };
  const RTL = new Set(["ar"]);
  let lang = "en";

  const fill = (text, args) =>
    args.length
      ? text.replace(/\{(\d+)\}/g, (m, i) => (i in args ? String(args[i]) : m))
      : text;

  const api = {
    TABLES,
    get lang() {
      return lang;
    },
    setLang(next) {
      lang = next in TABLES ? next : "en";
    },
    dir: () => (RTL.has(lang) ? "rtl" : "ltr"),
    T(text, ...args) {
      const table = TABLES[lang];
      return fill(table?.[text] ?? text, args);
    },
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.OceanI18n = api;
})();
