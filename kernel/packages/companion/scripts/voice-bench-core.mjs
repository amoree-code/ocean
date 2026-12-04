// Pure scoring for the voice benchmark (T-347 S7v-0). No I/O, so it is unit-tested.
//
// Arabic text is normalised before scoring so that spelling choices a listener would not hear
// (diacritics, hamza forms, taa marbuta, Persian letters used for Iraqi sounds) do not count as
// errors. English is lower-cased. Punctuation is dropped.

const DIACRITICS = /[ً-ْٰـ]/g; // harakat, dagger alif, tatweel
const PUNCT = /[\p{P}\p{S}]/gu;
const LETTER_MAP = {
  أ: "ا",
  إ: "ا",
  آ: "ا",
  ٱ: "ا",
  ى: "ي",
  ة: "ه",
  ؤ: "و",
  ئ: "ي",
  چ: "ج",
  گ: "ك",
  ڤ: "ف",
  پ: "ب",
};
const DIGITS = "٠١٢٣٤٥٦٧٨٩";

export function normalize(text) {
  let s = String(text).toLowerCase().replace(DIACRITICS, "");
  s = s.replace(/[؀-ۿ]/g, (c) => LETTER_MAP[c] ?? c);
  s = s.replace(/[٠-٩]/g, (d) => String(DIGITS.indexOf(d)));
  s = s.replace(PUNCT, " ");
  // "الـ staging" and "الstaging" both mean the English word with an Arabic article.
  s = s.replace(/(^|\s)ال(?=[a-z])/g, "$1");
  return s
    .split(/\s+/)
    .filter((w) => w && w !== "ال")
    .join(" ");
}

export function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[n];
}

// Edits and reference length for words and for letters (spaces ignored), so totals can be
// summed across sentences into a corpus-level rate.
export function score(reference, hypothesis) {
  const ref = normalize(reference);
  const hyp = normalize(hypothesis);
  const rw = ref ? ref.split(" ") : [];
  const hw = hyp ? hyp.split(" ") : [];
  const rc = [...ref.replace(/ /g, "")];
  const hc = [...hyp.replace(/ /g, "")];
  return {
    wordEdits: editDistance(rw, hw),
    words: rw.length,
    charEdits: editDistance(rc, hc),
    chars: rc.length,
  };
}

const EXPECTED_LANG = {
  iraqi: ["ar"],
  msa: ["ar"],
  en: ["en"],
  mixed: ["ar", "en"],
};

export function languageOk(kind, detected) {
  if (!detected) return null;
  return (EXPECTED_LANG[kind] ?? []).includes(detected);
}

// Pull what we need from whisper-cli's stderr.
export function parseWhisperLog(log) {
  const num = (re) => {
    const m = log.match(re);
    return m ? Number(m[1]) : null;
  };
  const lang = log.match(/auto-detected language: (\w+)/);
  return {
    language: lang ? lang[1] : null,
    loadMs: num(/load time =\s+([\d.]+) ms/),
    totalMs: num(/total time =\s+([\d.]+) ms/),
  };
}

// rows: { model, kind, wordEdits, words, charEdits, chars, workMs, audioSec, langOk }
// Returns one line per model and kind, plus an "all" line per model.
export function summarize(rows) {
  const groups = new Map();
  const add = (key, r) => {
    const g = groups.get(key) ?? {
      model: r.model,
      kind: key.split("|")[1],
      n: 0,
      wordEdits: 0,
      words: 0,
      charEdits: 0,
      chars: 0,
      workMs: 0,
      audioSec: 0,
      langChecked: 0,
      langRight: 0,
    };
    g.n++;
    g.wordEdits += r.wordEdits;
    g.words += r.words;
    g.charEdits += r.charEdits;
    g.chars += r.chars;
    g.workMs += r.workMs;
    g.audioSec += r.audioSec;
    if (r.langOk !== null && r.langOk !== undefined) {
      g.langChecked++;
      if (r.langOk) g.langRight++;
    }
    groups.set(key, g);
  };
  for (const r of rows) {
    add(`${r.model}|${r.kind}`, r);
    add(`${r.model}|all`, r);
  }
  return [...groups.values()].map((g) => ({
    model: g.model,
    kind: g.kind,
    n: g.n,
    wer: g.words ? g.wordEdits / g.words : 0,
    cer: g.chars ? g.charEdits / g.chars : 0,
    msPerClip: g.n ? g.workMs / g.n : 0,
    rtf: g.audioSec ? g.workMs / 1000 / g.audioSec : 0,
    langRight: g.langChecked ? g.langRight / g.langChecked : null,
  }));
}

export const pct = (x) => (x === null ? "–" : `${(x * 100).toFixed(1)} %`);
