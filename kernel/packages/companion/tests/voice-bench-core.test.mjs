import assert from "node:assert/strict";
import { test } from "node:test";
import {
  editDistance,
  languageOk,
  normalize,
  parseWhisperLog,
  score,
  summarize,
} from "../scripts/voice-bench-core.mjs";

test("normalize drops diacritics, punctuation and spelling-only differences", () => {
  assert.equal(
    normalize("مرحباً، شلونك اليوم؟"),
    normalize("مرحبا شلونك اليوم"),
  );
  assert.equal(normalize("أريد إرسال آخر رسالة"), "اريد ارسال اخر رساله");
  assert.equal(normalize("باچر"), normalize("باجر"));
  assert.equal(normalize("What's ON my list?"), "what s on my list");
  assert.equal(normalize("٣ مهام"), "3 مهام");
});

test("normalize treats the Arabic article before an English word as nothing", () => {
  assert.equal(normalize("للـ staging بعد الـ build"), "لل staging بعد build");
  assert.equal(normalize("الbuild"), "build");
});

test("editDistance counts insertions, deletions and substitutions", () => {
  assert.equal(editDistance([], ["a"]), 1);
  assert.equal(editDistance(["a", "b", "c"], ["a", "x", "c", "d"]), 2);
  assert.equal(editDistance([..."kitten"], [..."sitting"]), 3);
});

test("score gives word and letter edits against the reference", () => {
  const s = score("شنو عندي مهام اليوم؟", "شنو عندك مهام اليوم");
  assert.equal(s.words, 4);
  assert.equal(s.wordEdits, 1);
  assert.equal(s.charEdits, 1);
  assert.deepEqual(score("Hello there.", "hello there"), {
    wordEdits: 0,
    words: 2,
    charEdits: 0,
    chars: 10,
  });
});

test("languageOk accepts either language for mixed sentences", () => {
  assert.equal(languageOk("iraqi", "ar"), true);
  assert.equal(languageOk("en", "ar"), false);
  assert.equal(languageOk("mixed", "en"), true);
  assert.equal(languageOk("msa", null), null);
});

test("parseWhisperLog reads language and timings", () => {
  const log = [
    "whisper_full_with_state: auto-detected language: ar (p = 0.98)",
    "whisper_print_timings:     load time =  1603.51 ms",
    "whisper_print_timings:    total time =  4657.17 ms",
  ].join("\n");
  assert.deepEqual(parseWhisperLog(log), {
    language: "ar",
    loadMs: 1603.51,
    totalMs: 4657.17,
  });
  assert.deepEqual(parseWhisperLog(""), {
    language: null,
    loadMs: null,
    totalMs: null,
  });
});

test("summarize gives corpus-level rates per kind and overall", () => {
  const rows = [
    {
      model: "m",
      kind: "iraqi",
      wordEdits: 1,
      words: 4,
      charEdits: 2,
      chars: 20,
      workMs: 500,
      audioSec: 2,
      langOk: true,
    },
    {
      model: "m",
      kind: "iraqi",
      wordEdits: 0,
      words: 6,
      charEdits: 0,
      chars: 30,
      workMs: 700,
      audioSec: 3,
      langOk: false,
    },
    {
      model: "m",
      kind: "en",
      wordEdits: 2,
      words: 10,
      charEdits: 4,
      chars: 50,
      workMs: 600,
      audioSec: 1,
      langOk: null,
    },
  ];
  const sum = summarize(rows);
  const iraqi = sum.find((g) => g.kind === "iraqi");
  assert.equal(iraqi.wer, 0.1);
  assert.equal(iraqi.langRight, 0.5);
  assert.equal(iraqi.msPerClip, 600);
  const all = sum.find((g) => g.kind === "all");
  assert.equal(all.n, 3);
  assert.equal(all.wer, 3 / 20);
  assert.equal(all.rtf, 1.8 / 6);
  assert.equal(sum.find((g) => g.kind === "en").langRight, null);
});
