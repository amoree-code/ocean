//! The wake word (T-347 S7v wake): say "Ocean" (أوشن) and it listens, no keys.
//!
//! - Everything stays on this Mac. The microphone is read continuously, but audio is only kept
//!   while someone is talking, only in memory, and is dropped as soon as the words are checked.
//!   Nothing is saved and nothing is sent anywhere.
//! - Talking is told by the speech detector (`vad.rs`) when its pack is installed, else by
//!   loudness. After the name, where no name is needed, loudness alone decides.
//! - Each utterance's first three seconds go through the fast Small pack; only when they start
//!   with the name does the routed pack (Arabic: the dialect pack) transcribe the whole thing.
//!   "Ocean, what is due today" is one breath; a bare "Ocean" arms the next sentence for a few
//!   seconds.
//! - The eye's own voice is not listened to: the gate is closed while it speaks and a moment
//!   after.
//! - Off by default (a setting). The orange microphone dot in the menu bar stays on while it is.
//!
//! The voice session (T-347 S7v session): after one request (keys or the name) the same listener
//! keeps going without the name, so a conversation needs no keys. Each pause in speech ends a
//! sentence; the eye answers, and while it thinks or speaks the microphone is not listened to.
//! The session ends on a goodbye (the eye decides) or after `SESSION_QUIET` with nothing said.
use crate::vad;
use crate::{log, settings, speech, voice};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

const FRAME_MS: usize = 30;
/// Quiet this long ends an utterance.
const END_SILENCE_FRAMES: u32 = 20; // 600 ms
/// Louder than the room for this long starts one.
const START_FRAMES: u32 = 3; // 90 ms
/// Speech shorter than this is a cough or a click. "أوشن" alone is about 200 ms of loud sound:
/// at 360 ms the bare name never reached the check (2026-12-05).
const MIN_SPEECH_FRAMES: u32 = 5; // 150 ms
const MAX_SEGMENT_SECONDS: f32 = 15.0;
const PRE_ROLL_FRAMES: usize = 8;
/// The speech detector answers a little after the word begins, so more is kept from before.
const DETECTOR_PRE_ROLL_FRAMES: usize = 16;
/// How often the loop looks for the detector pack appearing or being deleted.
const DETECTOR_CHECK: Duration = Duration::from_secs(2);
/// The name is checked in the start of the utterance only.
const CHECK_SECONDS: usize = 3;
/// After a bare "Ocean", the next sentence counts for this long.
const ARMED_SECONDS: u64 = 6;
/// The gate stays shut this long after the eye stops speaking (room echo).
const DEAF_AFTER_SPEECH: Duration = Duration::from_millis(900);
/// A voice session ends after this long with nothing said (not counting thinking or speaking).
pub const SESSION_QUIET: Duration = Duration::from_secs(20);

// ---------------------------------------------------------------- the name

const FILLERS: &[&str] = &["hey", "hi", "hello", "ok", "okay", "ya", "yeah", "hala", "يا", "هاي", "هلا", "هلو", "مرحبا", "اهلا"];
/// What recognizers write for "Ocean", normalized (see `normalize_token`).
const NAMES: &[&str] = &["ocean", "oceans", "oshan", "ochen", "oshin", "oshun", "osean", "ashan", "aushan", "oshen", "ocian", "اوشن", "اوشين", "اوشان", "اوشون"];

/// Lowercase, no diacritics or tatweel, one alef, one heh; letters only.
pub fn normalize_token(token: &str) -> String {
    token
        .chars()
        .filter_map(|c| match c {
            '\u{064B}'..='\u{065F}' | '\u{0670}' | '\u{0640}' => None,
            'أ' | 'إ' | 'آ' | 'ٱ' => Some('ا'),
            'ة' => Some('ه'),
            c if c.is_alphabetic() => Some(c.to_lowercase().next().unwrap_or(c)),
            _ => None,
        })
        .collect()
}

fn distance(a: &str, b: &str) -> usize {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.iter().enumerate() {
        let mut prev = row[0];
        row[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let cur = row[j + 1];
            row[j + 1] = (prev + usize::from(ca != cb)).min(row[j] + 1).min(cur + 1);
            prev = cur;
        }
    }
    row[b.len()]
}

fn is_name(token: &str) -> bool {
    let t = normalize_token(token);
    t.chars().count() >= 4 && NAMES.iter().any(|n| distance(&t, n) <= 1)
}

/// The words after the name when the line starts with it ("Ocean, what is due" or "يا أوشن شلونك"),
/// else None. A greeting may come before the name.
pub fn after_name(text: &str) -> Option<String> {
    let words: Vec<&str> = text.split_whitespace().collect();
    // The name first, or after up to two greetings ("hey", "يا", "hey hey").
    let fillers = words.iter().take_while(|w| FILLERS.contains(&normalize_token(w).as_str())).count().min(2);
    let at = match words.get(fillers) {
        Some(w) if is_name(w) => fillers,
        _ => return None,
    };
    // The name said or heard twice ("Ocean. Ocean.") is still just the name.
    let after = words[at + 1..].iter().take_while(|w| is_name(w)).count();
    let rest = words[at + 1 + after..].join(" ");
    // The comma after the name goes; the rest keeps its own punctuation.
    Some(rest.trim_start_matches(|c: char| c.is_whitespace() || ",.:;!?،؟-".contains(c)).trim_end().to_string())
}

// ---------------------------------------------------------------- hearing an utterance

/// Cuts a stream of 30 ms frames into utterances: by the speech detector when it is there, else by
/// loudness, with a floor that adapts to the room.
pub struct Segmenter {
    noise: f32,
    loud: u32,
    quiet: u32,
    speech: u32,
    in_speech: bool,
    pre: VecDeque<Vec<f32>>,
    cur: Vec<f32>,
    max_samples: usize,
    /// The last sound dropped as too short: (loud frames, gate), for the log.
    pub dropped: Option<(u32, f32)>,
}

fn rms(frame: &[f32]) -> f32 {
    if frame.is_empty() {
        return 0.0;
    }
    (frame.iter().map(|s| s * s).sum::<f32>() / frame.len() as f32).sqrt()
}

impl Segmenter {
    pub fn new(rate: u32) -> Self {
        Self {
            noise: 0.004,
            loud: 0,
            quiet: 0,
            speech: 0,
            in_speech: false,
            pre: VecDeque::new(),
            cur: Vec::new(),
            max_samples: (rate as f32 * MAX_SEGMENT_SECONDS) as usize,
            dropped: None,
        }
    }

    pub fn reset(&mut self) {
        self.loud = 0;
        self.quiet = 0;
        self.speech = 0;
        self.in_speech = false;
        self.pre.clear();
        self.cur.clear();
    }

    /// Feeds one frame; returns a finished utterance (the audio so far, mono, native rate).
    #[cfg(test)]
    pub fn feed(&mut self, frame: &[f32]) -> Option<Vec<f32>> {
        self.feed_as(frame, None)
    }

    /// `feed`, with the speech detector's answer for this frame; None lets loudness decide.
    pub fn feed_as(&mut self, frame: &[f32], speech: Option<bool>) -> Option<Vec<f32>> {
        let level = rms(frame);
        let gate = (self.noise * 3.0).max(0.015);
        let loud = speech.unwrap_or(level > gate);
        let pre_roll = if speech.is_some() { DETECTOR_PRE_ROLL_FRAMES } else { PRE_ROLL_FRAMES };
        if !self.in_speech {
            self.noise = 0.95 * self.noise + 0.05 * level.min(0.05);
            self.pre.push_back(frame.to_vec());
            while self.pre.len() > pre_roll {
                self.pre.pop_front();
            }
            self.loud = if loud { self.loud + 1 } else { 0 };
            if self.loud >= START_FRAMES {
                self.in_speech = true;
                self.speech = self.loud;
                self.quiet = 0;
                self.cur = self.pre.drain(..).flatten().collect();
            }
            return None;
        }
        self.cur.extend_from_slice(frame);
        if loud {
            self.speech += 1;
            self.quiet = 0;
        } else {
            self.quiet += 1;
        }
        if self.quiet >= END_SILENCE_FRAMES || self.cur.len() >= self.max_samples {
            let enough = self.speech >= MIN_SPEECH_FRAMES;
            if !enough {
                self.dropped = Some((self.speech, gate));
            }
            let audio = std::mem::take(&mut self.cur);
            self.reset();
            return enough.then_some(audio);
        }
        None
    }
}

// ---------------------------------------------------------------- running

#[derive(Default)]
pub struct Wake {
    stop: Mutex<Option<Arc<AtomicBool>>>,
}

impl Wake {
    fn lock(&self) -> std::sync::MutexGuard<'_, Option<Arc<AtomicBool>>> {
        self.stop.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn running(&self) -> bool {
        self.lock().is_some()
    }

    pub fn stop(&self) {
        if let Some(flag) = self.lock().take() {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

// ---------------------------------------------------------------- the voice session

#[derive(Default)]
struct SessionState {
    on: bool,
    /// The eye is waiting for an answer or running an approved action.
    busy: bool,
    last: Option<Instant>,
}

#[derive(Default)]
pub struct Session(Mutex<SessionState>);

impl Session {
    fn lock(&self) -> std::sync::MutexGuard<'_, SessionState> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn active(&self) -> bool {
        self.lock().on
    }

    pub fn busy(&self) -> bool {
        let s = self.lock();
        s.on && s.busy
    }

    /// Whether the quiet limit has passed. Thinking and speaking keep the session alive.
    fn quiet_over(&self, now: Instant, speaking: bool) -> bool {
        let mut s = self.lock();
        if !s.on {
            return false;
        }
        if s.busy || speaking {
            s.last = Some(now);
            return false;
        }
        session_expired(s.last, now)
    }
}

/// Pure for the tests: a session with no activity time yet never expires.
fn session_expired(last: Option<Instant>, now: Instant) -> bool {
    last.is_some_and(|t| now.saturating_duration_since(t) >= SESSION_QUIET)
}

/// Whether a delivered request starts (or keeps) a session: the setting, default on.
pub fn session_wanted(values: &serde_json::Map<String, Value>) -> bool {
    values.get("voice.session").and_then(Value::as_bool) != Some(false)
}

/// A request was just heard: the session is on (or stays on) and busy until the eye frees it.
pub fn session_heard(app: &AppHandle) {
    let started = {
        let state = app.state::<Session>();
        let mut s = state.lock();
        let started = !s.on;
        s.on = true;
        s.busy = true;
        s.last = Some(Instant::now());
        started
    };
    if started {
        log::line("session: on");
        let _ = app.emit("voice-session", json!({ "on": true }));
        sync(app, &app.state::<settings::Settings>().values());
    }
}

/// The name alone: a session that listens at once (not busy, nothing to answer yet).
fn session_open(app: &AppHandle) {
    let started = {
        let state = app.state::<Session>();
        let mut s = state.lock();
        let started = !s.on;
        s.on = true;
        s.busy = false;
        s.last = Some(Instant::now());
        started
    };
    if started {
        log::line("session: on (name)");
        let _ = app.emit("voice-session", json!({ "on": true }));
    }
}

/// A short system sound: Ocean heard its name.
fn chime() {
    let _ = std::process::Command::new("afplay")
        .args(["-v", "0.5", "/System/Library/Sounds/Pop.aiff"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn();
}

/// The eye is done (answer spoken, or nothing to say): listen again.
pub fn session_free(app: &AppHandle) {
    let state = app.state::<Session>();
    let mut s = state.lock();
    s.busy = false;
    s.last = Some(Instant::now());
}

/// The eye is working again without a new sentence (an approved action is running).
pub fn session_hold(app: &AppHandle) {
    let state = app.state::<Session>();
    let mut s = state.lock();
    if s.on {
        s.busy = true;
        s.last = Some(Instant::now());
    }
}

/// Ends the session: "words" (a goodbye), "quiet", "keys" or "off".
pub fn session_end(app: &AppHandle, reason: &str) {
    let was = {
        let state = app.state::<Session>();
        let mut s = state.lock();
        let was = s.on;
        *s = SessionState::default();
        was
    };
    if was {
        log::line(&format!("session: off ({reason})"));
        let _ = app.emit("voice-session", json!({ "on": false, "reason": reason }));
        sync(app, &app.state::<settings::Settings>().values());
    }
}

/// Turns the listener on or off to match the settings and the session. Safe to call on every
/// change.
pub fn sync(app: &AppHandle, values: &serde_json::Map<String, Value>) {
    let on = |id: &str| values.get(id).and_then(Value::as_bool) == Some(true);
    if !on("voice.listen") || !session_wanted(values) {
        // Settings that rule the session out end it (the listener follows below).
        let state = app.state::<Session>();
        let mut s = state.lock();
        if s.on {
            *s = SessionState::default();
            drop(s);
            let _ = app.emit("voice-session", json!({ "on": false, "reason": "off" }));
        }
    }
    let want = on("voice.listen") && (on("voice.wake") || app.state::<Session>().active());
    let wake = app.state::<Wake>();
    if want == wake.running() {
        return;
    }
    if !want {
        wake.stop();
        let _ = app.emit("wake-state", false);
        return;
    }
    let flag = Arc::new(AtomicBool::new(false));
    *wake.lock() = Some(flag.clone());
    let app = app.clone();
    std::thread::spawn(move || {
        let result = run(&app, &flag);
        // A failure ends the listener and says why; a stop is silent.
        let wake = app.state::<Wake>();
        let mut slot = wake.lock();
        if slot.as_ref().is_some_and(|f| Arc::ptr_eq(f, &flag)) {
            *slot = None;
        }
        drop(slot);
        let _ = app.emit("wake-state", false);
        if let Err(e) = result {
            // No microphone, no session: the eye stops showing that it listens.
            session_end(&app, "off");
            log::line(&format!("wake: {e}"));
            let _ = app.emit("voice-state", json!({ "phase": "error", "message": format!("Listening for Ocean stopped: {e}") }));
        }
    });
}

fn run(app: &AppHandle, stop: &AtomicBool) -> Result<(), String> {
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    let device = cpal::default_host().default_input_device().ok_or("no microphone")?;
    let config = device.default_input_config().map_err(|e| e.to_string())?;
    let rate = config.sample_rate();
    let channels = config.channels() as usize;
    let (tx, rx) = mpsc::channel::<Vec<f32>>();
    let err = |e| log::line(&format!("microphone: {e}"));
    macro_rules! build {
        ($t:ty) => {{
            let tx = tx.clone();
            device.build_input_stream(
                config.clone().into(),
                move |data: &[$t], _: &_| {
                    let mono: Vec<f32> = data
                        .chunks(channels.max(1))
                        .map(|c| c.iter().map(|&s| <f32 as cpal::FromSample<$t>>::from_sample_(s)).sum::<f32>() / c.len() as f32)
                        .collect();
                    let _ = tx.send(mono);
                },
                err,
                None,
            )
        }};
    }
    let stream = match config.sample_format() {
        cpal::SampleFormat::F32 => build!(f32),
        cpal::SampleFormat::I16 => build!(i16),
        cpal::SampleFormat::I32 => build!(i32),
        other => return Err(format!("unsupported microphone format {other}")),
    }
    .map_err(|e| e.to_string())?;
    stream.play().map_err(|e| e.to_string())?;
    let _ = app.emit("wake-state", true);
    log::line("wake: listening for the name");

    let frame_len = rate as usize * FRAME_MS / 1000;
    let mut seg = Segmenter::new(rate);
    let mut pending: Vec<f32> = Vec::new();
    let mut deaf_until = Instant::now();
    let mut armed: Option<Instant> = None;
    let detector_path = voice::packs_dir(&crate::data_dir(app).unwrap_or_default()).join(vad::FILE);
    let mut detector: Option<vad::Detector> = None;
    let mut detector_broken = false;
    let mut look_at = Instant::now();
    while !stop.load(Ordering::SeqCst) {
        match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(chunk) => pending.extend(chunk),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return Err("the microphone went away".into()),
        }
        if armed.is_some_and(|t| Instant::now() > t) {
            armed = None;
            let _ = app.emit("voice-state", json!({ "phase": "idle" }));
        }
        let session = app.state::<Session>();
        if session.quiet_over(Instant::now(), app.state::<speech::Speaker>().is_speaking()) {
            session_end(app, "quiet");
        }
        if Instant::now() >= look_at {
            look_at = Instant::now() + DETECTOR_CHECK;
            if !detector_path.is_file() {
                detector = None;
                detector_broken = false;
            } else if detector.is_none() && !detector_broken {
                match vad::Detector::load(&detector_path) {
                    Ok(d) => detector = Some(d),
                    Err(e) => {
                        detector_broken = true;
                        log::line(&format!("wake: speech detector not loaded: {e}"));
                    }
                }
            }
        }
        while pending.len() >= frame_len {
            let frame: Vec<f32> = pending.drain(..frame_len).collect();
            if app.state::<speech::Speaker>().is_speaking() {
                deaf_until = Instant::now() + DEAF_AFTER_SPEECH;
            }
            if Instant::now() < deaf_until || app.state::<voice::Voice>().occupied() || session.busy() {
                seg.reset();
                continue;
            }
            // The detector only listens for the name. Where no name is needed, loudness still
            // decides, so quiet talk across the room is not taken for a request.
            let mut speech = None;
            if armed.is_none() && !session.active() {
                if let Some(d) = detector.as_mut() {
                    speech = d.speech(&voice::resample(&frame, rate, voice::RATE));
                    if speech.is_none() {
                        detector = None;
                        detector_broken = true;
                    }
                }
            }
            let heard = seg.feed_as(&frame, speech);
            if let Some((frames, gate)) = seg.dropped.take() {
                log::line(&format!("wake: too short ({} ms loud, gate {gate:.3})", frames as usize * FRAME_MS));
            }
            if let Some(audio) = heard {
                // Heard an utterance: while it is checked the stream queues up behind.
                handle(app, audio, rate, &mut armed);
                pending.clear();
            }
        }
    }
    drop(stream);
    log::line("wake: stopped");
    Ok(())
}

/// One utterance (already mono: the stream callback averages the channels).
fn handle(app: &AppHandle, audio: Vec<f32>, rate: u32, armed: &mut Option<Instant>) {
    let audio16 = voice::resample(&audio, rate, voice::RATE);
    drop(audio);
    if voice::peak(&audio16) < 0.01 {
        return;
    }
    let dir = voice::packs_dir(&crate::data_dir(app).unwrap_or_default());
    let values = app.state::<settings::Settings>().values();
    let v = app.state::<voice::Voice>();
    // Armed by a bare "Ocean", or inside a voice session: this sentence is the request, no name
    // needed.
    let follow_up = armed.take_if(|t| Instant::now() <= *t).is_some() || app.state::<Session>().active();
    let rest_quick = if follow_up {
        None
    } else {
        let head = &audio16[..audio16.len().min(voice::RATE as usize * CHECK_SECONDS)];
        let quick = voice::quick_text(&v, &dir, head);
        match quick.as_ref().ok().and_then(|t| after_name(t)) {
            Some(rest) => Some(rest),
            None => {
                // Not for Ocean: dropped. The log keeps the first four words (normalized, on this
                // Mac only), to tune the name list against how the owner says it.
                let head = quick.as_ref().map(|t| t.split_whitespace().take(4).map(normalize_token).collect::<Vec<_>>().join(" "));
                log::line(&format!("wake: not the name ({:?})", head));
                return;
            }
        }
    };
    // From here the audio is used: the keys wait, the eye shows it.
    let _ = app.emit("voice-state", json!({ "phase": "transcribing" }));
    let result = voice::transcribe_busy(&v, &dir, &values, &audio16, &|| voice::listing(app));
    drop(audio16);
    let t = match result {
        Ok(t) => t,
        Err(e) => {
            log::line(&format!("wake: {e}"));
            let _ = app.emit("voice-state", json!({ "phase": "idle" }));
            return;
        }
    };
    // The quick check heard in English, so its words are only good for "was it a bare name". When
    // the full (routed) text does not show the name, it is sent whole: an Arabic sentence must not
    // be replaced by its English spelling.
    let text = if follow_up {
        t.text.clone()
    } else {
        match after_name(&t.text) {
            Some(rest) => rest,
            None if rest_quick.as_deref().is_some_and(|r| r.chars().any(char::is_alphanumeric)) => t.text.clone(),
            None => String::new(),
        }
    };
    if text.chars().filter(|c| c.is_alphanumeric()).count() < 2 {
        if follow_up {
            let _ = app.emit("voice-state", json!({ "phase": "idle" }));
        } else {
            // Just the name: say so (a sound and the talk box), then listen for the sentence. The
            // owner waits for a sign; six silent seconds read as "nothing happens" (2026-12-04).
            chime();
            if crate::session_on_wake(app) {
                // The talk box opens only when an answer will come to it; in "check the text
                // first" the sentence goes to the summon bar instead.
                let _ = app.emit("voice-wake", ());
                session_open(app);
                let _ = app.emit("voice-state", json!({ "phase": "idle" }));
            } else {
                *armed = Some(Instant::now() + Duration::from_secs(ARMED_SECONDS));
                let _ = app.emit("voice-state", json!({ "phase": "listening" }));
            }
            log::line("wake: the name alone, listening");
        }
        return;
    }
    log::line(&format!("wake: {} chars, {}, pack {}, {} ms", text.chars().count(), t.language, t.pack, t.ms));
    let _ = app.emit("voice-state", json!({ "phase": "idle" }));
    crate::deliver_transcript(app, text, t.language);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_arabic_greeting_heard_in_english_still_finds_the_name() {
        assert_eq!(after_name("Ya Ocean, shlonak?").as_deref(), Some("shlonak?"));
        assert_eq!(after_name("Hala Oshin what is due").as_deref(), Some("what is due"));
        assert_eq!(after_name("yeah I think so"), None);
        assert_eq!(after_name("hey hey Ocean open it").as_deref(), Some("open it"));
        assert_eq!(after_name("hey there"), None);
    }

    #[test]
    fn a_session_ends_only_after_the_quiet_limit() {
        let t = Instant::now();
        assert!(!session_expired(None, t + SESSION_QUIET * 2));
        assert!(!session_expired(Some(t), t + SESSION_QUIET - Duration::from_millis(1)));
        assert!(session_expired(Some(t), t + SESSION_QUIET));
    }

    #[test]
    fn thinking_and_speaking_keep_a_session_alive() {
        let s = Session::default();
        let t = Instant::now();
        assert!(!s.quiet_over(t + SESSION_QUIET * 3, false), "no session, nothing ends");
        {
            let mut st = s.lock();
            st.on = true;
            st.busy = true;
            st.last = Some(t);
        }
        assert!(!s.quiet_over(t + SESSION_QUIET * 2, false), "busy resets the clock");
        s.lock().busy = false;
        let later = t + SESSION_QUIET * 2;
        assert!(!s.quiet_over(later, true), "speaking resets the clock");
        assert!(!s.quiet_over(later + SESSION_QUIET / 2, false));
        assert!(s.quiet_over(later + SESSION_QUIET, false));
    }

    #[test]
    fn the_session_setting_is_on_unless_turned_off() {
        let mut v = serde_json::Map::new();
        assert!(session_wanted(&v));
        v.insert("voice.session".into(), Value::Bool(false));
        assert!(!session_wanted(&v));
    }

    #[test]
    fn the_name_is_found_at_the_start() {
        assert_eq!(after_name("Ocean, what is due today?").as_deref(), Some("what is due today?"));
        assert_eq!(after_name("hey ocean open the queue").as_deref(), Some("open the queue"));
        assert_eq!(after_name("اوشن شلونك اليوم").as_deref(), Some("شلونك اليوم"));
        assert_eq!(after_name("يا أوشن، شنو عدنا اليوم؟").as_deref(), Some("شنو عدنا اليوم؟"));
        assert_eq!(after_name("أوشَن").as_deref(), Some(""));
        assert_eq!(after_name("Ocean.").as_deref(), Some(""));
    }

    #[test]
    fn near_spellings_count_and_other_words_do_not() {
        assert!(is_name("Oshan"));
        assert!(is_name("اوشين"));
        assert!(is_name("Oceans"));
        assert!(after_name("the ocean is deep").is_none());
        assert!(after_name("what is the ocean").is_none());
        assert!(after_name("occasion").is_none());
        assert!(after_name("").is_none());
        assert!(after_name("اوشن").is_some());
    }

    #[test]
    fn a_repeated_name_is_still_the_name_alone() {
        assert_eq!(after_name("Ocean. Ocean. Ocean.").as_deref(), Some(""));
        assert_eq!(after_name("Ocean, ocean, what is due").as_deref(), Some("what is due"));
    }

    #[test]
    fn distance_counts_edits() {
        assert_eq!(distance("ocean", "ocean"), 0);
        assert_eq!(distance("ocean", "oceon"), 1);
        assert_eq!(distance("ocean", "occasion"), 4);
    }

    fn tone(len: usize, amp: f32) -> Vec<f32> {
        (0..len).map(|i| if i % 2 == 0 { amp } else { -amp }).collect()
    }

    #[test]
    fn an_utterance_is_cut_out_of_the_quiet() {
        let mut s = Segmenter::new(16_000);
        let frame = 480;
        let mut got = None;
        for _ in 0..30 {
            assert!(s.feed(&tone(frame, 0.002)).is_none());
        }
        for _ in 0..25 {
            assert!(s.feed(&tone(frame, 0.2)).is_none());
        }
        for _ in 0..40 {
            if let Some(a) = s.feed(&tone(frame, 0.002)) {
                got = Some(a);
                break;
            }
        }
        let audio = got.expect("the utterance should end after the silence");
        // 25 loud frames, the pre-roll, and the 600 ms of quiet that ended it.
        assert!(audio.len() >= 25 * frame && audio.len() <= (25 + PRE_ROLL_FRAMES + 21) * frame);
    }

    #[test]
    fn a_short_word_alone_is_an_utterance() {
        let mut s = Segmenter::new(16_000);
        for _ in 0..10 {
            assert!(s.feed(&tone(480, 0.002)).is_none());
        }
        // About 210 ms of speech, like the bare name.
        for _ in 0..7 {
            assert!(s.feed(&tone(480, 0.2)).is_none());
        }
        let mut cut = None;
        for _ in 0..30 {
            cut = cut.or(s.feed(&tone(480, 0.002)));
        }
        assert!(cut.is_some(), "the bare name must reach the check");
        assert!(s.dropped.is_none());
    }

    #[test]
    fn clicks_and_steady_noise_are_not_utterances() {
        let mut s = Segmenter::new(16_000);
        for _ in 0..10 {
            assert!(s.feed(&tone(480, 0.002)).is_none());
        }
        // A click: two loud frames only.
        for _ in 0..2 {
            assert!(s.feed(&tone(480, 0.3)).is_none());
        }
        for _ in 0..60 {
            assert!(s.feed(&tone(480, 0.002)).is_none());
        }
        // The room gets louder and stays so: the floor follows it, nothing is cut.
        for _ in 0..200 {
            assert!(s.feed(&tone(480, 0.01)).is_none());
        }
    }

    #[test]
    fn a_very_long_talk_is_cut_at_the_limit() {
        let mut s = Segmenter::new(16_000);
        let mut cut = None;
        for i in 0..1000 {
            if let Some(a) = s.feed(&tone(480, 0.2)) {
                cut = Some((i, a.len()));
                break;
            }
        }
        let (_, len) = cut.expect("cut at the limit");
        assert!(len >= (16_000.0 * MAX_SEGMENT_SECONDS) as usize);
    }

    /// The wake check on real recordings, through the same segmenter, quick check and name match
    /// as the app. `name-*.wav` should each wake it once; `room*.wav` (talk without the name)
    /// should never. Needs the packs and recordings on this Mac, so it is ignored by default:
    /// With the detector pack in that folder, a second run uses it, to compare.
    /// OCEAN_VOICE_PACKS=<dir> OCEAN_VOICE_CLIPS=<dir> cargo test --release --lib wake_real -- --ignored --nocapture
    #[test]
    #[ignore]
    fn wake_real() {
        let packs = std::path::PathBuf::from(std::env::var("OCEAN_VOICE_PACKS").unwrap());
        let clips = std::path::PathBuf::from(std::env::var("OCEAN_VOICE_CLIPS").unwrap());
        wake_run(&packs, &clips, None);
        if packs.join(vad::FILE).is_file() {
            wake_run(&packs, &clips, Some(vad::Detector::load(&packs.join(vad::FILE)).unwrap()));
        }
    }

    fn wake_run(packs: &std::path::Path, clips: &std::path::Path, mut detector: Option<vad::Detector>) {
        let v = voice::Voice::default();
        let how = if detector.is_some() { "detector" } else { "loudness" };
        let mut gate_ms = 0_u128;
        let mut paths: Vec<_> = std::fs::read_dir(clips).unwrap().filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "wav")).collect();
        paths.sort();
        let (mut names, mut woke, mut room_sec, mut false_wakes, mut checks, mut check_ms) = (0, 0, 0.0_f32, 0, 0, 0_u128);
        for path in paths {
            let id = path.file_stem().unwrap().to_string_lossy().to_string();
            let (raw, rate, ch) = voice::read_wav(&path);
            let mut audio = voice::resample(&voice::downmix(&raw, ch), rate, voice::RATE);
            audio.extend(std::iter::repeat_n(0.0, voice::RATE as usize)); // a second of quiet ends the last utterance
            let mut seg = Segmenter::new(voice::RATE);
            let (mut heard, mut hit, mut dropped) = (vec![], false, 0);
            for frame in audio.chunks(voice::RATE as usize * FRAME_MS / 1000) {
                let started = Instant::now();
                let speech = detector.as_mut().and_then(|d| d.speech(frame));
                gate_ms += started.elapsed().as_micros();
                let utterance = seg.feed_as(frame, speech);
                if seg.dropped.take().is_some() {
                    dropped += 1;
                }
                let Some(u) = utterance else { continue };
                if voice::peak(&u) < 0.01 {
                    continue;
                }
                let head = &u[..u.len().min(voice::RATE as usize * CHECK_SECONDS)];
                let started = Instant::now();
                let text = voice::quick_text(&v, packs, head).unwrap_or_default();
                check_ms += started.elapsed().as_millis();
                checks += 1;
                let named = after_name(&text).is_some();
                hit |= named;
                heard.push(format!("{}{text}", if named { "* " } else { "" }));
            }
            if id.starts_with("room") {
                room_sec += audio.len() as f32 / voice::RATE as f32 - 1.0;
                false_wakes += heard.iter().filter(|h| h.starts_with("* ")).count();
                for h in heard.iter().filter(|h| h.starts_with("* ")) {
                    println!("{id} | false wake | {h}");
                }
                println!("{id} | {} utterances, {dropped} too short", heard.len());
            } else {
                names += 1;
                woke += hit as usize;
                println!("{id} | {} | {} | {dropped} too short", if hit { "woke" } else { "MISSED" }, heard.join(" / "));
            }
        }
        println!("{how} | gate took {:.0} ms in all", gate_ms as f64 / 1000.0);
        println!("summary {how} | name {woke}/{names} | false wakes {false_wakes} in {:.1} min of room talk | {checks} checks, {:.0} ms each", room_sec / 60.0, check_ms as f64 / checks.max(1) as f64);
    }

    #[test]
    fn the_detector_decides_instead_of_loudness() {
        let frame = |level: f32| vec![level; 480];
        // Quiet speech the gate would miss is cut, with more kept from before it.
        let mut seg = Segmenter::new(16_000);
        for _ in 0..40 {
            assert!(seg.feed_as(&frame(0.001), Some(false)).is_none());
        }
        let mut cut = None;
        for i in 0..40 {
            cut = cut.or(seg.feed_as(&frame(0.008), Some(i < 10)));
        }
        let audio = cut.expect("quiet speech is an utterance");
        assert!(audio.len() >= (DETECTOR_PRE_ROLL_FRAMES + 10) * 480, "{}", audio.len());
        // A loud noise that is not speech is nothing.
        let mut seg = Segmenter::new(16_000);
        assert!((0..100).all(|_| seg.feed_as(&frame(0.5), Some(false)).is_none()));
        // No answer from the detector: loudness, as before.
        let mut seg = Segmenter::new(16_000);
        let heard = (0..60).filter_map(|i| seg.feed_as(&frame(if i < 20 { 0.2 } else { 0.001 }), None)).count();
        assert_eq!(heard, 1);
    }
}
