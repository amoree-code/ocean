//! Listening (T-347 S7v): hold the talk keys, speak, let go; the speech becomes text on this Mac
//! and opens in the summon bar to check before anything is sent.
//!
//! - Audio lives in memory only. It is never written to a file and never sent anywhere.
//! - Engines are packs (whisper.cpp models). None ships with the app: the user downloads one
//!   from Settings > Voice (size and source shown first). The only network use is that click; a
//!   stopped download continues from where it stopped.
//! - Routing comes from the S7v-0 benchmark on the owner's voice: Arabic goes to the Iraqi dialect
//!   pack, English to turbo (the dialect pack writes English in Arabic letters).
use crate::log;
use crate::speech_remote;
use crate::vad;
use serde::Serialize;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

/// Whisper wants 16 kHz mono.
pub const RATE: u32 = 16_000;
/// A press shorter than this is a slip of the finger, not speech.
pub const MIN_SECONDS: f32 = 0.4;
/// Whisper reads 30-second windows; a long hold is cut here rather than growing without end.
pub const MAX_SECONDS: f32 = 60.0;

pub struct Pack {
    pub id: &'static str,
    pub label: &'static str,
    pub file: &'static str,
    pub bytes: u64,
    /// None: we do not host it, the user imports the file.
    pub url: Option<&'static str>,
    pub sha256: Option<&'static str>,
    pub licence: &'static str,
    pub source: &'static str,
    pub english: bool,
}

impl Pack {
    /// Turns speech into text; the speech detector does not.
    pub fn hears_words(&self) -> bool {
        self.id != vad::PACK
    }
}

pub const PACKS: &[Pack] = &[
    Pack {
        id: "small",
        label: "Small",
        file: "ggml-small.bin",
        bytes: 487_601_967,
        url: Some("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin"),
        sha256: Some("1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b"),
        licence: "MIT",
        source: "huggingface.co/ggerganov/whisper.cpp",
        english: true,
    },
    Pack {
        id: "turbo",
        label: "Turbo",
        file: "ggml-large-v3-turbo.bin",
        bytes: 1_624_555_275,
        url: Some(
            "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin",
        ),
        sha256: Some("1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69"),
        licence: "MIT",
        source: "huggingface.co/ggerganov/whisper.cpp",
        english: true,
    },
    Pack {
        id: "dialect",
        label: "Iraqi dialect",
        file: "ggml-dialect.bin",
        bytes: 874_188_075,
        // A third-party whisper.cpp conversion (q8_0) of oddadmix/whisper-large-v3-turbo-arabic-
        // dialectal-v2, byte for byte the file the S7v-0 benchmark measured. The hash pins it: a
        // changed file is refused.
        url: Some(
            "https://huggingface.co/JoaoZaokk/whisper-large-v3-turbo-arabic-dialectal-v2-ggml/resolve/main/ggml-whisper-large-v3-turbo-arabic-dialectal-v2-q8_0.bin",
        ),
        sha256: Some("7c8eae29df8fb8c2e783f70798ad65ece8aeacf153a7159b7334d6d5369690cd"),
        licence: "Apache-2.0",
        source: "oddadmix Arabic dialect Whisper, huggingface.co/JoaoZaokk (whisper.cpp)",
        english: false,
    },
    Pack {
        id: vad::PACK,
        label: "Speech detector",
        file: vad::FILE,
        bytes: 885_098,
        url: Some("https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v6.2.0.bin"),
        sha256: Some("2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987"),
        licence: "MIT",
        source: "Silero voice activity detection, huggingface.co/ggml-org/whisper-vad",
        english: false,
    },
];

pub fn pack(id: &str) -> Option<&'static Pack> {
    PACKS.iter().find(|p| p.id == id)
}

pub fn packs_dir(data: &Path) -> PathBuf {
    data.join("voice-packs")
}

// ---------------------------------------------------------------- pure parts (tested)

/// Interleaved frames to one channel.
pub fn downmix(data: &[f32], channels: usize) -> Vec<f32> {
    if channels <= 1 {
        return data.to_vec();
    }
    data.chunks(channels).map(|f| f.iter().sum::<f32>() / f.len() as f32).collect()
}

/// Linear resampling. Speech for Whisper needs no better filter than this.
pub fn resample(input: &[f32], from: u32, to: u32) -> Vec<f32> {
    if from == to || input.is_empty() {
        return input.to_vec();
    }
    let ratio = from as f64 / to as f64;
    let len = ((input.len() as f64) / ratio).floor() as usize;
    (0..len)
        .map(|i| {
            let pos = i as f64 * ratio;
            let at = pos.floor() as usize;
            let next = input.get(at + 1).copied().unwrap_or(input[at]);
            let frac = (pos - at as f64) as f32;
            input[at] * (1.0 - frac) + next * frac
        })
        .collect()
}

/// Loudest sample, to tell a silent microphone from speech.
pub fn peak(samples: &[f32]) -> f32 {
    samples.iter().fold(0.0_f32, |m, s| m.max(s.abs()))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Route {
    /// The pack that detects the language, when the setting is auto and a choice is needed.
    pub detect_with: Option<&'static str>,
    pub arabic: Option<&'static str>,
    pub english: Option<&'static str>,
}

fn setting<'a>(values: &'a Map<String, Value>, id: &str, default: &'a str) -> &'a str {
    values.get(id).and_then(Value::as_str).unwrap_or(default)
}

/// Which pack hears which language, from the settings and the packs on disk. The preferred pack
/// when installed, else the best installed one that can hear that language.
pub fn route(values: &Map<String, Value>, installed: &[&str]) -> Route {
    let has = |id: &str| installed.contains(&id);
    let first = |want: &str, order: &[&'static str], english: bool| -> Option<&'static str> {
        let fits = |p: &&Pack| has(p.id) && (!english || p.english);
        pack(want)
            .filter(fits)
            .map(|p| p.id)
            .or_else(|| order.iter().copied().find(|id| pack(id).as_ref().is_some_and(fits)))
    };
    let arabic = first(setting(values, "voice.packArabic", "dialect"), &["dialect", "turbo", "small"], false);
    let english = first(setting(values, "voice.packEnglish", "turbo"), &["turbo", "small"], true);
    let detect_with = match setting(values, "voice.language", "auto") {
        "auto" if arabic.is_some() && english.is_some() && arabic != english => {
            // Detection needs a model that knows both languages. Small is the fastest and picked
            // the language right on 95 % of the owner's clips; else the English pack.
            if has("small") { Some("small") } else { english }
        }
        _ => None,
    };
    Route { detect_with, arabic, english }
}

/// The language to transcribe in, before any detection: fixed by the setting, or the only one
/// a pack exists for.
pub fn fixed_language(values: &Map<String, Value>, route: &Route) -> Option<&'static str> {
    match setting(values, "voice.language", "auto") {
        "ar" => Some("ar"),
        "en" => Some("en"),
        _ if route.detect_with.is_none() => match (route.arabic, route.english) {
            (Some(a), Some(e)) if a == e => None, // one multilingual pack: let it detect
            (Some(_), None) => Some("ar"),
            (None, Some(_)) => None,
            _ => None,
        },
        _ => None,
    }
}

/// Where a request goes when a pack setting names an adopted speech-to-text server: the setting's
/// value and the language to say, or None to use the built-in packs. `detect` is only asked when
/// the two languages are set differently; None from it means no built-in pack can tell.
pub fn adopted_choice(
    values: &Map<String, Value>,
    detect: impl FnOnce() -> Option<&'static str>,
) -> (Option<String>, Option<&'static str>) {
    let ar = setting(values, "voice.packArabic", "dialect");
    let en = setting(values, "voice.packEnglish", "turbo");
    let adopted = |v: &str| v.starts_with(speech_remote::PREFIX).then(|| v.to_string());
    if adopted(ar).is_none() && adopted(en).is_none() {
        return (None, None);
    }
    match setting(values, "voice.language", "auto") {
        "ar" => (adopted(ar), Some("ar")),
        "en" => (adopted(en), Some("en")),
        _ if ar == en => (adopted(ar), None), // one server for both: it detects
        _ => match detect() {
            Some("en") => (adopted(en), Some("en")),
            Some(_) => (adopted(ar), Some("ar")),
            // Nothing here can tell the language: the server is left to, the Arabic one first.
            None => (adopted(ar).or_else(|| adopted(en)), None),
        },
    }
}

/// The language of a server's text, when none was asked for.
fn language_of(text: &str) -> &'static str {
    if text.chars().any(|c| ('\u{0600}'..='\u{06FF}').contains(&c)) { "ar" } else { "en" }
}

// ---------------------------------------------------------------- packs on disk

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackInfo {
    id: &'static str,
    label: &'static str,
    bytes: u64,
    licence: &'static str,
    source: &'static str,
    downloadable: bool,
    installed: bool,
    english: bool,
    /// False for the speech detector, which turns nothing into text.
    words: bool,
    /// Bytes so far while a download runs.
    progress: Option<u64>,
    /// Bytes an earlier, stopped download left; the next Download continues from there.
    partial: Option<u64>,
}

pub fn installed(dir: &Path) -> Vec<&'static str> {
    PACKS.iter().filter(|p| p.hears_words() && dir.join(p.file).is_file()).map(|p| p.id).collect()
}

#[derive(Default)]
struct Inner {
    /// Pack id -> bytes so far, while downloading.
    downloads: HashMap<&'static str, u64>,
    cancel: HashMap<&'static str, Arc<AtomicBool>>,
    /// Loaded models with their working state, kept so the next sentence pays neither the load
    /// nor the buffer setup again.
    models: HashMap<&'static str, Arc<Mutex<whisper_rs::WhisperState>>>,
    recording: Option<Recording>,
    busy: bool,
}

#[derive(Default)]
pub struct Voice {
    inner: Mutex<Inner>,
}

impl Voice {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The microphone is in use for a press of the talk keys, or its speech is being turned into
    /// text. The wake word waits.
    pub fn occupied(&self) -> bool {
        let inner = self.lock();
        inner.busy || inner.recording.is_some()
    }

    pub fn list(&self, dir: &Path) -> Vec<PackInfo> {
        let inner = self.lock();
        PACKS
            .iter()
            .map(|p| PackInfo {
                id: p.id,
                label: p.label,
                bytes: p.bytes,
                licence: p.licence,
                source: p.source,
                downloadable: p.url.is_some(),
                installed: dir.join(p.file).is_file(),
                english: p.english,
                words: p.hears_words(),
                progress: inner.downloads.get(p.id).copied(),
                partial: std::fs::metadata(part_path(dir, p))
                    .ok()
                    .map(|m| m.len())
                    .filter(|&n| n > 0),
            })
            .collect()
    }

    /// Frees the loaded models. Called on quit: the GPU backend aborts the process if a model
    /// is still alive when its own teardown runs at exit.
    pub fn unload(&self) {
        self.lock().models.clear();
    }

    pub fn cancel(&self, id: &str) {
        if let Some(flag) = self.lock().cancel.get(id) {
            flag.store(true, Ordering::SeqCst);
        }
    }

    pub fn delete(&self, dir: &Path, id: &str) -> Result<(), String> {
        let p = pack(id).ok_or("unknown pack")?;
        let mut inner = self.lock();
        if inner.downloads.contains_key(p.id) {
            return Err("still downloading".into());
        }
        inner.models.remove(p.id);
        for file in [dir.join(p.file), part_path(dir, p)] {
            match std::fs::remove_file(file) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e.to_string()),
            }
        }
        Ok(())
    }
}

fn part_path(dir: &Path, p: &Pack) -> PathBuf {
    dir.join(format!("{}.part", p.file))
}

fn emit_packs(app: &AppHandle) {
    let _ = app.emit("voice-packs", ());
}

/// Downloads a pack on its own thread: to `<file>.part`, checking the size and SHA-256, then
/// renamed into place. A cancelled or broken download keeps its `.part` and the next one
/// continues from there. Progress goes out as `voice-packs` events, at most four a second.
pub fn download(app: &AppHandle, dir: PathBuf, id: &str) -> Result<(), String> {
    let p = pack(id).ok_or("unknown pack")?;
    let url = p.url.ok_or("this pack is imported from a file, not downloaded")?;
    let voice = app.state::<Voice>();
    let flag = Arc::new(AtomicBool::new(false));
    {
        let mut inner = voice.lock();
        if inner.downloads.contains_key(p.id) {
            return Ok(());
        }
        inner.downloads.insert(p.id, 0);
        inner.cancel.insert(p.id, flag.clone());
    }
    emit_packs(app);
    let app = app.clone();
    std::thread::spawn(move || {
        let result = fetch(&app, &dir, p, url, &flag);
        {
            let voice = app.state::<Voice>();
            let mut inner = voice.lock();
            inner.downloads.remove(p.id);
            inner.cancel.remove(p.id);
        }
        match &result {
            Ok(()) => log::line(&format!("voice pack {}: installed", p.id)),
            Err(e) => log::line(&format!("voice pack {}: {e}", p.id)),
        }
        let _ = app.emit(
            "voice-pack-done",
            json!({ "id": p.id, "label": p.label, "ok": result.is_ok(), "error": result.err() }),
        );
        emit_packs(&app);
    });
    Ok(())
}

fn fetch(app: &AppHandle, dir: &Path, p: &Pack, url: &str, stop: &AtomicBool) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let part = part_path(dir, p);
    let mut hash = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    // What an earlier try left is hashed again, so the download continues instead of restarting.
    let mut got = hash_file(&part, &mut hash, &mut buf).unwrap_or(0);
    if got > p.bytes {
        hash = Sha256::new();
        got = 0;
    }
    let mut outcome = Ok(());
    if got < p.bytes {
        let mut request = ureq::get(url).timeout(Duration::from_secs(60 * 60));
        if got > 0 {
            request = request.set("Range", &format!("bytes={got}-"));
        }
        let response = request.call().map_err(|e| format!("download failed: {e}"))?;
        if got > 0 && response.status() != 206 {
            // The server sent the whole file: start over.
            hash = Sha256::new();
            got = 0;
        }
        let mut out = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .append(got > 0)
            .truncate(got == 0)
            .open(&part)
            .map_err(|e| e.to_string())?;
        app.state::<Voice>().lock().downloads.insert(p.id, got);
        emit_packs(app);
        let mut reader = response.into_reader();
        let mut told = Instant::now();
        outcome = loop {
            if stop.load(Ordering::SeqCst) {
                break Err("cancelled".to_string());
            }
            let n = match reader.read(&mut buf) {
                Ok(0) => break Ok(()),
                Ok(n) => n,
                Err(e) => break Err(format!("download stopped: {e}")),
            };
            hash.update(&buf[..n]);
            if let Err(e) = out.write_all(&buf[..n]) {
                break Err(e.to_string());
            }
            got += n as u64;
            if told.elapsed() > Duration::from_millis(250) {
                told = Instant::now();
                app.state::<Voice>().lock().downloads.insert(p.id, got);
                emit_packs(app);
            }
        };
    }
    // Cancelled or cut off: the part stays for next time.
    outcome?;
    let digest = hex(&hash.finalize());
    let wrong = if got != p.bytes {
        Some(format!("wrong size: {got} bytes, expected {}", p.bytes))
    } else if p.sha256.is_some_and(|want| want != digest) {
        Some("checksum does not match; the file was removed".to_string())
    } else {
        None
    };
    if let Some(e) = wrong {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }
    std::fs::rename(&part, dir.join(p.file)).map_err(|e| e.to_string())
}

/// Feeds a file into the hash and returns its length; None when there is no file.
fn hash_file(path: &Path, hash: &mut Sha256, buf: &mut [u8]) -> Option<u64> {
    let mut file = std::fs::File::open(path).ok()?;
    let mut total = 0u64;
    loop {
        let n = file.read(buf).ok()?;
        if n == 0 {
            return Some(total);
        }
        hash.update(&buf[..n]);
        total += n as u64;
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

// ---------------------------------------------------------------- the microphone

struct Recording {
    stop: std::sync::mpsc::Sender<()>,
    done: std::sync::mpsc::Receiver<Result<(Vec<f32>, u32), String>>,
    started: Instant,
}

/// Opens the default microphone on its own thread (a CoreAudio stream stays on the thread that
/// made it) and collects samples in memory until told to stop.
fn open_mic() -> Result<Recording, String> {
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    let (stop_tx, stop_rx) = std::sync::mpsc::channel::<()>();
    let (done_tx, done_rx) = std::sync::mpsc::channel();
    let (ready_tx, ready_rx) = std::sync::mpsc::channel::<Result<(), String>>();
    std::thread::spawn(move || {
        let setup = || -> Result<(cpal::Stream, Arc<Mutex<Vec<f32>>>, u32), String> {
            let device = cpal::default_host()
                .default_input_device()
                .ok_or("no microphone")?;
            let config = device.default_input_config().map_err(|e| e.to_string())?;
            let rate = config.sample_rate();
            let channels = config.channels() as usize;
            let cap = (rate as f32 * MAX_SECONDS) as usize * channels;
            let buf = Arc::new(Mutex::new(Vec::<f32>::with_capacity(rate as usize * 10)));
            let sink = buf.clone();
            let err = |e| log::line(&format!("microphone: {e}"));
            macro_rules! build {
                ($t:ty) => {
                    device.build_input_stream(
                        config.clone().into(),
                        move |data: &[$t], _: &_| {
                            let mut b = sink.lock().unwrap_or_else(|e| e.into_inner());
                            if b.len() < cap {
                                b.extend(data.iter().map(|&s| <f32 as cpal::FromSample<$t>>::from_sample_(s)));
                            }
                        },
                        err,
                        None,
                    )
                };
            }
            let stream = match config.sample_format() {
                cpal::SampleFormat::F32 => build!(f32),
                cpal::SampleFormat::I16 => build!(i16),
                cpal::SampleFormat::I32 => build!(i32),
                other => return Err(format!("unsupported microphone format {other}")),
            }
            .map_err(|e| e.to_string())?;
            stream.play().map_err(|e| e.to_string())?;
            let _ = channels;
            Ok((stream, buf, rate))
        };
        match setup() {
            Err(e) => {
                let _ = ready_tx.send(Err(e));
            }
            Ok((stream, buf, rate)) => {
                let _ = ready_tx.send(Ok(()));
                let _ = stop_rx.recv();
                drop(stream);
                let data = std::mem::take(&mut *buf.lock().unwrap_or_else(|e| e.into_inner()));
                let _ = done_tx.send(Ok((data, rate)));
            }
        }
    });
    ready_rx
        .recv_timeout(Duration::from_secs(5))
        .map_err(|_| "the microphone did not open".to_string())??;
    Ok(Recording { stop: stop_tx, done: done_rx, started: Instant::now() })
}

/// The channel count the default microphone delivers, to downmix with.
fn mic_channels() -> usize {
    use cpal::traits::{DeviceTrait, HostTrait};
    cpal::default_host()
        .default_input_device()
        .and_then(|d| d.default_input_config().ok())
        .map(|c| c.channels() as usize)
        .unwrap_or(1)
}

fn state(app: &AppHandle, phase: &str, extra: Value) {
    let mut v = json!({ "phase": phase });
    // Errors reach the owner as a bubble; the log keeps them too, for "it does not work".
    if phase == "error" {
        log::line(&format!("voice error: {}", extra.get("message").and_then(Value::as_str).unwrap_or("")));
    }
    if let (Some(o), Value::Object(e)) = (v.as_object_mut(), extra) {
        o.extend(e);
    }
    let _ = app.emit("voice-state", v);
}

impl Voice {
    /// Starts listening. Fails when it is already listening or still turning speech into text.
    pub fn start(&self, app: &AppHandle) -> Result<(), String> {
        let mut inner = self.lock();
        if inner.busy || inner.recording.is_some() {
            return Err("already listening".into());
        }
        let rec = open_mic().inspect_err(|e| state(app, "error", json!({ "message": e })))?;
        inner.recording = Some(rec);
        drop(inner);
        state(app, "listening", json!({}));
        Ok(())
    }

    /// Stops listening and returns 16 kHz mono speech, or None for a press too short to be speech.
    fn stop(&self) -> Result<Option<Vec<f32>>, String> {
        let rec = self.lock().recording.take().ok_or("not listening")?;
        let held = rec.started.elapsed().as_secs_f32();
        let _ = rec.stop.send(());
        let (raw, rate) = rec
            .done
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| "the microphone did not stop".to_string())??;
        if held < MIN_SECONDS {
            return Ok(None);
        }
        let mono = downmix(&raw, mic_channels());
        Ok(Some(resample(&mono, rate, RATE)))
    }
}

// ---------------------------------------------------------------- speech to text

fn load_model(path: &Path) -> Result<whisper_rs::WhisperContext, String> {
    // Flash attention on, as whisper-cli has it by default: without it a clip takes several
    // times longer on Apple Silicon.
    let mut params = whisper_rs::WhisperContextParameters::default();
    params.flash_attn(true);
    whisper_rs::WhisperContext::new_with_params(path, params).map_err(|e| e.to_string())
}

fn model(voice: &Voice, dir: &Path, id: &'static str) -> Result<Arc<Mutex<whisper_rs::WhisperState>>, String> {
    if let Some(m) = voice.lock().models.get(id) {
        return Ok(m.clone());
    }
    let p = pack(id).ok_or("unknown pack")?;
    let started = Instant::now();
    let state = load_model(&dir.join(p.file))?.create_state().map_err(|e| e.to_string())?;
    let state = Arc::new(Mutex::new(state));
    log::line(&format!("voice pack {id}: loaded in {} ms", started.elapsed().as_millis()));
    voice.lock().models.insert(id, state.clone());
    Ok(state)
}

fn threads() -> usize {
    std::thread::available_parallelism().map(|n| n.get().min(4)).unwrap_or(4)
}

/// Arabic or English, from a detect-only pass (whisper.cpp stops after picking the language).
/// Faster than the separate `lang_detect` call, which encodes the audio a second time.
fn detect(st: &Mutex<whisper_rs::WhisperState>, audio: &[f32]) -> Result<&'static str, String> {
    let mut st = st.lock().unwrap_or_else(|e| e.into_inner());
    let mut params = whisper_rs::FullParams::new(whisper_rs::SamplingStrategy::Greedy { best_of: 1 });
    params.set_language(None);
    params.set_detect_language(true);
    params.set_n_threads(threads() as i32);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_special(false);
    params.set_print_timestamps(false);
    st.full(params, audio).map_err(|e| e.to_string())?;
    let code = whisper_rs::get_lang_str(st.full_lang_id_from_state()).unwrap_or("");
    Ok(if code == "en" { "en" } else { "ar" })
}

/// How a pass is limited. `Full` is a whole request; `Quick` is the wake check, which needs only
/// the first words of a few seconds of audio.
#[derive(Clone, Copy, PartialEq)]
enum Pass {
    Full,
    Quick,
}

/// Encoder frames for `samples` of 16 kHz audio (50 a second; 1500 is the model's 30 s window),
/// with a margin: the encoder otherwise runs the full 30 s for a 3 s clip. Measured on the wake
/// check (T-347 E, 2026-12-05, Small pack, M1 Pro): 309 ms a check down to about 100, and the
/// bare name heard 20/20 instead of 5/20, since the padding of silence made it write "." instead.
/// Margins of 16 and 128 frames scored the same; 64 is kept.
fn audio_ctx(samples: usize) -> i32 {
    (samples * 50 / RATE as usize + 64).min(1500) as i32
}

fn transcribe_with(st: &Mutex<whisper_rs::WhisperState>, audio: &[f32], lang: Option<&str>, pass: Pass) -> Result<(String, String), String> {
    let mut st = st.lock().unwrap_or_else(|e| e.into_inner());
    // Greedy: beam search measured slower here (S7v, 2026-12-04).
    let mut params = whisper_rs::FullParams::new(whisper_rs::SamplingStrategy::Greedy { best_of: 1 });
    params.set_language(Some(lang.unwrap_or("auto")));
    params.set_n_threads(threads() as i32);
    params.set_translate(false);
    params.set_no_context(true);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_special(false);
    params.set_print_timestamps(false);
    // No prompt: a "Hey Ocean" prompt made the check drop the name at the start of a line
    // ("Ocean, what's on my list?" came out without it), and no-prompt scored 20/20 (E,
    // 2026-12-05). The first words are enough to find the name; 12 tokens also stop a repeat loop.
    if pass == Pass::Quick {
        params.set_audio_ctx(audio_ctx(audio.len()));
        params.set_single_segment(true);
        params.set_max_tokens(12);
    }
    st.full(params, audio).map_err(|e| e.to_string())?;
    let text: String = st
        .as_iter()
        .filter_map(|s| s.to_str_lossy().ok().map(|t| t.into_owned()))
        .collect::<Vec<_>>()
        .join("")
        .trim()
        .to_string();
    let detected = whisper_rs::get_lang_str(st.full_lang_id_from_state()).unwrap_or("?").to_string();
    Ok((text, lang.map(str::to_string).unwrap_or(detected)))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transcript {
    pub text: String,
    pub language: String,
    /// The built-in pack's id, or the adopted server's name.
    pub pack: String,
    pub ms: u128,
}

fn finished(text: String, language: String, pack: &str, started: Instant) -> Transcript {
    // English work words in an Arabic line come back in Latin ("ديپلوي" → "deploy").
    let text = if language == "ar" { crate::respell::latin_terms(&text) } else { text };
    Transcript { text, language, pack: pack.to_string(), ms: started.elapsed().as_millis() }
}

/// Turns speech into text: with the adopted server the settings name, else the routed pack.
/// `listing` is `GET /voices`, asked only when a setting names a server. A server that is gone or
/// fails leaves the built-in packs to hear the same recording.
pub fn transcribe(
    voice: &Voice,
    dir: &Path,
    values: &Map<String, Value>,
    audio: &[f32],
    listing: &dyn Fn() -> Option<Value>,
) -> Result<Transcript, String> {
    let have = installed(dir);
    let r = route(values, &have);
    let started = Instant::now();
    let local = !(r.arabic.is_none() && r.english.is_none());
    // Never the dialect pack: it does not tell English from Arabic.
    let detector = ["small", "turbo"].into_iter().find(|id| have.contains(id));
    let mut heard = None;
    let (chosen, asked) = adopted_choice(values, || {
        let id = detector?;
        let lang = model(voice, dir, id).and_then(|m| detect(&m, audio)).ok();
        heard = lang;
        lang
    });
    let mut failed = None;
    if let Some(chosen) = chosen {
        let server = listing().and_then(|l| speech_remote::find_listener(&l, &chosen));
        let answer = match &server {
            Some(s) => speech_remote::transcribe(s, audio, RATE, asked).map(|text| (text, s.name.clone())),
            None => Err("it is no longer registered, or the Ocean service is not answering".into()),
        };
        match answer {
            Ok((text, name)) => {
                let language = asked.unwrap_or_else(|| language_of(&text)).to_string();
                return Ok(finished(text, language, &name, started));
            }
            Err(e) => {
                log::line(&format!("voice: the adopted speech server failed: {e}"));
                failed = Some("The speech server did not answer.".to_string());
            }
        }
    }
    if !local {
        return Err(failed.unwrap_or_else(|| "no voice pack installed".into()));
    }
    let lang = match (fixed_language(values, &r), heard, r.detect_with) {
        (Some(l), _, _) | (None, Some(l), _) => Some(l),
        (None, None, Some(id)) => Some(detect(&*model(voice, dir, id)?, audio)?),
        (None, None, None) => None,
    };
    let id = match lang {
        Some("ar") => r.arabic.or(r.english),
        Some(_) => r.english.or(r.arabic),
        None => r.english.or(r.arabic),
    }
    .ok_or("no voice pack installed")?;
    let (text, language) = transcribe_with(&*model(voice, dir, id)?, audio, lang, Pass::Full)?;
    Ok(finished(text, language, id, started))
}

/// A fast look at what was said, for the wake word: the Small pack when installed (else the
/// first English one), heard as English. Returns the text only.
pub fn quick_text(voice: &Voice, dir: &Path, audio: &[f32]) -> Result<String, String> {
    let have = installed(dir);
    let id = ["small", "turbo"].into_iter().find(|id| have.contains(id)).ok_or("no voice pack installed")?;
    // English only: the name is an English word, and left to guess from three seconds the pack
    // wrote Korean and Hindi for an Arabic sentence (2026-12-04). "يا أوشن" comes out "Ya Ocean".
    Ok(transcribe_with(&*model(voice, dir, id)?, audio, Some("en"), Pass::Quick)?.0)
}

/// `transcribe`, holding the microphone's busy flag so the talk keys wait their turn.
pub fn transcribe_busy(
    voice: &Voice,
    dir: &Path,
    values: &Map<String, Value>,
    audio: &[f32],
    listing: &dyn Fn() -> Option<Value>,
) -> Result<Transcript, String> {
    voice.lock().busy = true;
    let result = transcribe(voice, dir, values, audio, listing);
    voice.lock().busy = false;
    result
}

/// The owner's adopted speech servers, from the service.
pub fn listing(app: &AppHandle) -> Option<Value> {
    app.state::<std::sync::Arc<crate::hub::Hub>>().request("/voices", "GET", None).json.into()
}

/// Stops listening and transcribes on a worker thread. `then` gets the text (never the audio).
pub fn finish(app: &AppHandle, dir: PathBuf, values: Map<String, Value>, then: impl FnOnce(&AppHandle, Transcript) + Send + 'static) {
    let voice = app.state::<Voice>();
    let audio = match voice.stop() {
        Ok(Some(a)) => a,
        Ok(None) => {
            state(app, "idle", json!({ "note": "too short" }));
            return;
        }
        Err(e) => {
            state(app, "error", json!({ "message": e }));
            return;
        }
    };
    if peak(&audio) < 0.003 {
        state(app, "error", json!({ "message": "The microphone heard nothing. Check its permission and input device." }));
        return;
    }
    voice.lock().busy = true;
    state(app, "transcribing", json!({}));
    let app = app.clone();
    std::thread::spawn(move || {
        let result = transcribe(&app.state::<Voice>(), &dir, &values, &audio, &|| listing(&app));
        drop(audio); // the speech leaves memory here
        app.state::<Voice>().lock().busy = false;
        match result {
            Ok(t) if t.text.is_empty() => state(&app, "error", json!({ "message": "Nothing was understood. Try again a little closer." })),
            Ok(t) => {
                log::line(&format!("voice: {} chars, {}, pack {}, {} ms", t.text.chars().count(), t.language, t.pack, t.ms));
                state(&app, "idle", json!({}));
                then(&app, t);
            }
            Err(e) => {
                log::line(&format!("voice: {e}"));
                state(&app, "error", json!({ "message": e }));
            }
        }
    });
}

/// 16-bit PCM WAV (as the benchmark records) to f32 samples and the rate.
#[cfg(test)]
pub(crate) fn read_wav(path: &Path) -> (Vec<f32>, u32, usize) {
    let b = std::fs::read(path).unwrap();
    let mut i = 12;
    let (mut rate, mut ch, mut data) = (0, 1, vec![]);
    while i + 8 <= b.len() {
        let id = &b[i..i + 4];
        let n = u32::from_le_bytes(b[i + 4..i + 8].try_into().unwrap()) as usize;
        let body = &b[i + 8..(i + 8 + n).min(b.len())];
        if id == b"fmt " {
            ch = u16::from_le_bytes([body[2], body[3]]) as usize;
            rate = u32::from_le_bytes(body[4..8].try_into().unwrap());
        } else if id == b"data" {
            data = body.chunks(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0).collect();
        }
        i += 8 + n + (n & 1);
    }
    (data, rate, ch)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn values(pairs: &[(&str, &str)]) -> Map<String, Value> {
        pairs.iter().map(|(k, v)| (k.to_string(), json!(v))).collect()
    }

    #[test]
    fn the_wake_check_encodes_only_the_clip() {
        assert_eq!(audio_ctx(RATE as usize * 3), 150 + 64);
        assert_eq!(audio_ctx(0), 64);
        assert_eq!(audio_ctx(RATE as usize * 60), 1500);
    }

    #[test]
    fn downmix_averages_channels() {
        assert_eq!(downmix(&[1.0, 0.0, 0.5, 0.5], 2), vec![0.5, 0.5]);
        assert_eq!(downmix(&[0.2, 0.4], 1), vec![0.2, 0.4]);
    }

    #[test]
    fn resample_keeps_duration() {
        let one_second = vec![0.1_f32; 48_000];
        assert_eq!(resample(&one_second, 48_000, RATE).len(), 16_000);
        assert_eq!(resample(&one_second, 16_000, 16_000).len(), 48_000);
        let ramp: Vec<f32> = (0..4).map(|i| i as f32).collect();
        assert_eq!(resample(&ramp, 2, 1), vec![0.0, 2.0]);
    }

    #[test]
    fn peak_reads_the_loudest_sample() {
        assert_eq!(peak(&[0.1, -0.7, 0.3]), 0.7);
        assert_eq!(peak(&[]), 0.0);
    }

    /// Network: a resumed download asks for the rest with a Range header, which has to survive
    /// the Hugging Face redirect to its file host. Run with `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn every_pack_url_resumes_with_a_range() {
        for p in PACKS {
            let r = ureq::get(p.url.unwrap())
                .set("Range", &format!("bytes={}-", p.bytes - 16))
                .call()
                .unwrap();
            assert_eq!(r.status(), 206, "{}", p.id);
            let mut tail = Vec::new();
            r.into_reader().read_to_end(&mut tail).unwrap();
            assert_eq!(tail.len(), 16, "{}", p.id);
        }
    }

    #[test]
    fn default_route_is_dialect_for_arabic_and_turbo_for_english() {
        let r = route(&Map::new(), &["small", "turbo", "dialect"]);
        assert_eq!(r, Route { detect_with: Some("small"), arabic: Some("dialect"), english: Some("turbo") });
        assert_eq!(route(&Map::new(), &["turbo", "dialect"]).detect_with, Some("turbo"));
        assert_eq!(fixed_language(&Map::new(), &r), None);
    }

    #[test]
    fn route_falls_back_to_what_is_installed() {
        let r = route(&Map::new(), &["small"]);
        assert_eq!(r, Route { detect_with: None, arabic: Some("small"), english: Some("small") });
        assert_eq!(fixed_language(&Map::new(), &r), None); // one pack, let it detect
        let only_dialect = route(&Map::new(), &["dialect"]);
        assert_eq!(only_dialect.english, None);
        assert_eq!(fixed_language(&Map::new(), &only_dialect), Some("ar"));
        assert_eq!(route(&Map::new(), &[]).arabic, None);
    }

    #[test]
    fn a_fixed_language_skips_detection() {
        let v = values(&[("voice.language", "en")]);
        let r = route(&v, &["turbo", "dialect"]);
        assert_eq!(r.detect_with, None);
        assert_eq!(fixed_language(&v, &r), Some("en"));
    }

    #[test]
    fn the_preferred_pack_wins_when_installed() {
        let v = values(&[("voice.packArabic", "turbo"), ("voice.packEnglish", "small")]);
        let r = route(&v, &["small", "turbo", "dialect"]);
        assert_eq!((r.arabic, r.english), (Some("turbo"), Some("small")));
        // English cannot go to the dialect pack even if a stored value says so.
        let bad = values(&[("voice.packEnglish", "dialect")]);
        assert_eq!(route(&bad, &["dialect", "small"]).english, Some("small"));
    }

    #[test]
    fn the_catalog_is_consistent() {
        for p in PACKS {
            assert_eq!(p.url.is_some(), p.sha256.is_some(), "{}", p.id);
            assert!(p.file.ends_with(".bin"));
        }
        assert!(PACKS.iter().all(|p| p.url.is_some()), "every pack downloads");
        assert!(pack("dialect").is_some_and(|p| !p.english));
    }

    /// Real speech through the same path as the talk keys. Needs the models and recordings on
    /// this Mac, so it is ignored by default:
    /// OCEAN_VOICE_PACKS=<dir> OCEAN_VOICE_CLIPS=<dir> cargo test --lib real_speech -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_speech() {
        let packs = PathBuf::from(std::env::var("OCEAN_VOICE_PACKS").unwrap());
        let clips = PathBuf::from(std::env::var("OCEAN_VOICE_CLIPS").unwrap());
        let voice = Voice::default();
        let mut names: Vec<_> = std::fs::read_dir(&clips).unwrap().filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "wav")).collect();
        names.sort();
        for path in names {
            let (raw, rate, ch) = read_wav(&path);
            let audio = resample(&downmix(&raw, ch), rate, RATE);
            let modes: Vec<String> = std::env::var("OCEAN_VOICE_MODES").unwrap_or("auto".into()).split(',').map(String::from).collect();
            for mode in &modes {
                let mut v: Map<String, Value> = [("voice.language".to_string(), json!(mode))].into_iter().collect();
                // Extra settings to compare routes: OCEAN_VOICE_SETTINGS="voice.packArabic=turbo,…"
                for kv in std::env::var("OCEAN_VOICE_SETTINGS").unwrap_or_default().split(',').filter(|s| !s.is_empty()) {
                    if let Some((k, val)) = kv.split_once('=') {
                        v.insert(k.to_string(), json!(val));
                    }
                }
                let t = transcribe(&voice, &packs, &v, &audio, &|| None).unwrap();
                println!("{} | {mode} | {} | {} | {} ms | {}", path.file_stem().unwrap().to_string_lossy(), t.language, t.pack, t.ms, t.text);
            }
        }
    }

    #[test]
    fn an_adopted_server_is_chosen_by_the_language_spoken() {
        let both = values(&[("voice.packArabic", "adopted:a/x"), ("voice.packEnglish", "adopted:a/x")]);
        let server = Some("adopted:a/x".to_string());
        assert_eq!(adopted_choice(&both, || panic!("one server detects")), (server.clone(), None));

        let mixed = values(&[("voice.packArabic", "adopted:a/x"), ("voice.packEnglish", "turbo")]);
        assert_eq!(adopted_choice(&mixed, || Some("ar")), (server.clone(), Some("ar")));
        assert_eq!(adopted_choice(&mixed, || Some("en")), (None, Some("en")));
        assert_eq!(adopted_choice(&mixed, || None), (server.clone(), None));

        let fixed = values(&[("voice.language", "en"), ("voice.packArabic", "adopted:a/x")]);
        assert_eq!(adopted_choice(&fixed, || panic!("the language is set")), (None, Some("en")));
        assert_eq!(adopted_choice(&Map::new(), || panic!("nothing adopted")), (None, None));
    }

    #[test]
    fn with_no_packs_a_missing_server_is_an_error_not_silence() {
        let voice = Voice::default();
        let v = values(&[("voice.packArabic", "adopted:a/x"), ("voice.packEnglish", "adopted:a/x")]);
        let none = std::env::temp_dir().join("ocean-no-packs-here");
        let gone = transcribe(&voice, &none, &v, &[0.1], &|| None).err().unwrap();
        assert!(gone.contains("speech server"), "{gone}");
        assert_eq!(transcribe(&voice, &none, &Map::new(), &[0.1], &|| None).err().unwrap(), "no voice pack installed");
    }
}
