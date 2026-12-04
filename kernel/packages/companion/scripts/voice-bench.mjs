// Voice benchmark (T-347 S7v-0). No UI: picks the default voice packs from measurements on this
// Mac instead of a guess. Everything runs locally; nothing is sent anywhere.
//
//   node packages/companion/scripts/voice-bench.mjs record [--device 0] [--only irq-01,en-02] [--redo]
//   node packages/companion/scripts/voice-bench.mjs stt [--models small,turbo,large-v3,dialect] [--lang auto]
//   node packages/companion/scripts/voice-bench.mjs tts
//   node packages/companion/scripts/voice-bench.mjs report
//   node packages/companion/scripts/voice-bench.mjs clean      deletes the recordings
//
// Needs whisper-cli and ffmpeg (Homebrew) and the macOS `say` command. The terminal running
// `record` needs microphone permission. Recordings stay in the data folder (outside the repo) so
// the models can be re-run; `clean` removes them. The app itself never writes audio to a file.
//
// Data folder: $OCEAN_VOICE_BENCH_DIR or ~/.local/share/ocean-voice-bench
// Models:      $OCEAN_WHISPER_MODELS  or ~/.local/share/whisper-models
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  languageOk,
  parseWhisperLog,
  pct,
  score,
  summarize,
} from "./voice-bench-core.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const data =
  process.env.OCEAN_VOICE_BENCH_DIR ||
  join(homedir(), ".local/share/ocean-voice-bench");
const modelsDir =
  process.env.OCEAN_WHISPER_MODELS ||
  join(homedir(), ".local/share/whisper-models");
const recDir = join(data, "recordings");
const resDir = join(data, "results");
const set = JSON.parse(
  readFileSync(join(here, "voice-bench-sentences.json"), "utf8"),
);

const MODELS = {
  small: "ggml-small.bin",
  turbo: "ggml-large-v3-turbo.bin",
  "large-v3": "ggml-large-v3.bin",
  dialect: "ggml-dialect-turbo-v2-q8_0.bin",
};
const VOICES = { ar: "Majed", en: "Samantha" };

const args = process.argv.slice(2);
const command = args[0];
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

function need(bin) {
  if (spawnSync("which", [bin]).status !== 0) {
    console.error(
      `${bin} is not installed (brew install ${bin === "whisper-cli" ? "whisper-cpp" : bin})`,
    );
    process.exit(1);
  }
}

function audioSeconds(file) {
  const r = spawnSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file],
    {
      encoding: "utf8",
    },
  );
  return Number(r.stdout.trim()) || 0;
}

function peakDb(file) {
  const r = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-i", file, "-af", "volumedetect", "-f", "null", "-"],
    { encoding: "utf8" },
  );
  const m = r.stderr.match(/max_volume: (-?[\d.]+) dB/);
  return m ? Number(m[1]) : -Infinity;
}

async function record() {
  need("ffmpeg");
  mkdirSync(recDir, { recursive: true });
  const device = opt("device", "0");
  const only = opt("only", "").split(",").filter(Boolean);
  const redo = args.includes("--redo");
  const lines = createInterface({ input: process.stdin });
  const ask = (q) => new Promise((resolve) => lines.question(q, resolve));
  const todo = set.sentences.filter(
    (s) =>
      (only.length ? only.includes(s.id) : true) &&
      (redo || only.length || !existsSync(join(recDir, `${s.id}.wav`))),
  );
  console.log(
    `${todo.length} to record, microphone device ${device} (list: ffmpeg -f avfoundation -list_devices true -i "")\n`,
  );
  if (args.includes("--auto")) {
    // Hands-free: the Mac says the sentence number and beeps, records a fixed time, beeps again.
    // The reader follows the numbered list on paper or another screen; no keyboard needed.
    lines.close();
    const seconds = opt("seconds", "7");
    const beep = (name) =>
      spawnSync("afplay", [`/System/Library/Sounds/${name}.aiff`]);
    spawnSync("say", ["-v", VOICES.ar, "نبدي"]);
    for (const s of todo) {
      const n = set.sentences.indexOf(s) + 1;
      const file = join(recDir, `${s.id}.wav`);
      console.log(`${n}. ${s.text}`);
      spawnSync("say", ["-v", VOICES.ar, String(n)]);
      beep("Tink");
      spawnSync("ffmpeg", [
        "-loglevel",
        "error",
        "-y",
        "-f",
        "avfoundation",
        "-i",
        `:${device}`,
        "-t",
        seconds,
        "-ar",
        "16000",
        "-ac",
        "1",
        file,
      ]);
      beep("Pop");
      const peak = peakDb(file);
      if (peak < -60) {
        rmSync(file, { force: true });
        spawnSync("say", ["-v", VOICES.ar, "ما وصلني صوت"]);
        console.error(
          `\n${s.id}: silent (peak ${peak} dB). Wrong microphone? Try another --device. Stopped.`,
        );
        process.exit(1);
      }
    }
    spawnSync("say", ["-v", VOICES.ar, "خلصنا"]);
    console.log(`\nDone. Recordings in ${recDir}. Next: voice-bench.mjs stt`);
    return;
  }
  for (const [i, s] of todo.entries()) {
    const file = join(recDir, `${s.id}.wav`);
    for (;;) {
      console.log(
        `\n[${i + 1}/${todo.length}] ${s.id} (${s.kind})\n\n    ${s.text}\n`,
      );
      await ask("Enter to start recording");
      const ff = spawn(
        "ffmpeg",
        [
          "-loglevel",
          "error",
          "-y",
          "-f",
          "avfoundation",
          "-i",
          `:${device}`,
          "-ar",
          "16000",
          "-ac",
          "1",
          file,
        ],
        {
          stdio: ["pipe", "inherit", "inherit"],
        },
      );
      await ask("  recording… Enter to stop");
      ff.stdin.write("q");
      await new Promise((r) => ff.on("exit", r));
      const sec = audioSeconds(file).toFixed(1);
      const next = (
        await ask(`  ${sec} s saved. Enter = next, p = play, r = redo: `)
      ).trim();
      if (next === "p") {
        spawnSync("afplay", [file]);
        if ((await ask("  Enter = keep, r = redo: ")).trim() !== "r") break;
      } else if (next !== "r") break;
    }
  }
  lines.close();
  console.log(`\nDone. Recordings in ${recDir}. Next: voice-bench.mjs stt`);
}

function stt() {
  need("whisper-cli");
  need("ffprobe");
  mkdirSync(resDir, { recursive: true });
  const lang = opt("lang", "auto");
  const names = opt("models", Object.keys(MODELS).join(",")).split(",");
  const clips = set.sentences.filter((s) =>
    existsSync(join(recDir, `${s.id}.wav`)),
  );
  if (!clips.length) {
    console.error(`No recordings in ${recDir}. Run: voice-bench.mjs record`);
    process.exit(1);
  }
  for (const name of names) {
    const model = join(modelsDir, MODELS[name] ?? name);
    if (!existsSync(model)) {
      console.log(`skip ${name}: ${model} not found`);
      continue;
    }
    const sizeMb = Math.round(statSync(model).size / 1e6);
    console.log(
      `\n${name} (${sizeMb} MB), language ${lang}, ${clips.length} clips`,
    );
    const rows = [];
    for (const s of clips) {
      const file = join(recDir, `${s.id}.wav`);
      const started = Date.now();
      const r = spawnSync(
        "whisper-cli",
        ["-m", model, "-f", file, "-l", lang, "-nt"],
        { encoding: "utf8" },
      );
      const wallMs = Date.now() - started;
      const log = parseWhisperLog(r.stderr);
      const text = r.stdout.trim();
      // Work time without loading the model, as the app keeps it loaded between presses.
      const workMs =
        log.totalMs !== null && log.loadMs !== null
          ? log.totalMs - log.loadMs
          : wallMs;
      const row = {
        model: name,
        id: s.id,
        kind: s.kind,
        reference: s.text,
        text,
        language: log.language,
        langOk: lang === "auto" ? languageOk(s.kind, log.language) : null,
        loadMs: log.loadMs,
        workMs,
        audioSec: audioSeconds(file),
        ...score(s.text, text),
      };
      rows.push(row);
      const w = row.words ? row.wordEdits / row.words : 0;
      console.log(
        `  ${s.id}  ${pct(w).padStart(7)}  ${String(Math.round(workMs)).padStart(5)} ms  ${text}`,
      );
    }
    writeFileSync(
      join(resDir, `stt-${name}-${lang}.json`),
      JSON.stringify({ model: name, sizeMb, lang, rows }, null, 2),
    );
  }
  console.log(`\nSaved in ${resDir}. Next: voice-bench.mjs report`);
}

function tts() {
  need("ffprobe");
  mkdirSync(resDir, { recursive: true });
  const tmp = join(data, "tts-tmp.aiff");
  const rows = [];
  for (const line of set.speak) {
    const voice = VOICES[line.lang];
    const runs = [];
    for (let k = 0; k < 3; k++) {
      const started = Date.now();
      spawnSync("say", ["-v", voice, "-o", tmp, line.text]);
      runs.push(Date.now() - started);
    }
    runs.sort((a, b) => a - b);
    const audioSec = audioSeconds(tmp);
    rows.push({
      engine: "system",
      voice,
      id: line.id,
      lang: line.lang,
      synthMs: runs[1],
      audioSec,
    });
    console.log(
      `  ${voice.padEnd(9)} ${line.id}  ${String(runs[1]).padStart(5)} ms for ${audioSec.toFixed(1)} s audio`,
    );
  }
  rmSync(tmp, { force: true });
  writeFileSync(join(resDir, "tts.json"), JSON.stringify({ rows }, null, 2));
  console.log(
    "\nPiper and the Iraqi voice are separate downloads; they are measured once their licences are cleared.",
  );
}

function report() {
  const files = existsSync(resDir)
    ? spawnSync("ls", [resDir], { encoding: "utf8" }).stdout.split("\n")
    : [];
  const runs = files
    .filter((f) => f.startsWith("stt-"))
    .map((f) => JSON.parse(readFileSync(join(resDir, f), "utf8")));
  const out = [
    "# Voice benchmark",
    "",
    `Machine: ${spawnSync("sysctl", ["-n", "machdep.cpu.brand_string"], { encoding: "utf8" }).stdout.trim()}`,
    "",
  ];
  if (runs.length) {
    out.push("## Listening (Whisper via whisper.cpp)", "");
    out.push(
      "Word error rate (letters in brackets), lower is better. Time is per clip with the model already loaded.",
      "",
    );
    out.push(
      "| Model | Size | Lang | Iraqi | MSA | English | Mixed | All | ms / clip | × real time | Language right | Load ms |",
    );
    out.push("|---|---|---|---|---|---|---|---|---|---|---|---|");
    for (const run of runs) {
      const sum = summarize(run.rows);
      const cell = (kind) => {
        const g = sum.find((x) => x.kind === kind);
        return g ? `${pct(g.wer)} (${pct(g.cer)})` : "–";
      };
      const all = sum.find((x) => x.kind === "all");
      const loads = run.rows.map((r) => r.loadMs).filter((x) => x !== null);
      const load = loads.length
        ? Math.round(loads.reduce((a, b) => a + b, 0) / loads.length)
        : "–";
      out.push(
        `| ${run.model} | ${run.sizeMb} MB | ${run.lang} | ${cell("iraqi")} | ${cell("msa")} | ${cell("en")} | ${cell("mixed")} | ${cell("all")} | ${Math.round(all.msPerClip)} | ${all.rtf.toFixed(2)} | ${pct(all.langRight)} | ${load} |`,
      );
    }
    out.push("");
  }
  if (existsSync(join(resDir, "tts.json"))) {
    const { rows } = JSON.parse(readFileSync(join(resDir, "tts.json"), "utf8"));
    out.push(
      "## Speaking",
      "",
      "Time to make the whole line (median of 3), so speech can start no later than this.",
      "",
    );
    out.push(
      "| Engine | Voice | Line | ms | Audio s |",
      "|---|---|---|---|---|",
    );
    for (const r of rows)
      out.push(
        `| ${r.engine} | ${r.voice} | ${r.id} | ${r.synthMs} | ${r.audioSec.toFixed(1)} |`,
      );
    out.push("");
  }
  const text = out.join("\n");
  writeFileSync(join(data, "report.md"), text);
  console.log(text);
  console.log(`\nWritten to ${join(data, "report.md")}`);
}

if (command === "record") await record();
else if (command === "stt") stt();
else if (command === "tts") tts();
else if (command === "report") report();
else if (command === "clean") {
  rmSync(recDir, { recursive: true, force: true });
  console.log(`Deleted ${recDir}`);
} else {
  console.log(
    "usage: voice-bench.mjs record | stt | tts | report | clean   (see the top of the file)",
  );
}
