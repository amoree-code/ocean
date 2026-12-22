//! Speaking (T-347 S7v): the eye says its bubbles aloud with the Mac's own voices.
//!
//! - The system voices run on this Mac through `say`; nothing is downloaded and nothing is sent
//!   to Apple. Arabic defaults to Majed, English to Samantha (S7v-0: ~0.8 s and ~0.9 s to speak).
//! - A line that mixes Arabic and English is cut into runs by script, and each run is read by its
//!   own voice, in order.
//! - A new line or the talk keys stop whatever is being said.
//! - A heavier Iraqi voice (Habibi) comes later as a pack; this module is the chain's first link.
use crate::hub::Hub;
use crate::log;
use crate::speech_remote::{self, Remote};
use serde::Serialize;
use serde_json::{Map, Value};
use std::io::Write;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::collections::VecDeque;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

/// `say`'s own rate in words per minute, at 100 %.
const BASE_WPM: f64 = 175.0;
/// Longer lines are cut: a bubble is a sentence or two, never a page.
const MAX_CHARS: usize = 600;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    Arabic,
    English,
}

fn script(c: char) -> Option<Lang> {
    match c as u32 {
        0x0600..=0x06FF | 0x0750..=0x077F | 0x08A0..=0x08FF | 0xFB50..=0xFDFF | 0xFE70..=0xFEFF => {
            // Arabic punctuation and digits are neutral: they follow the words around them.
            if c.is_alphabetic() { Some(Lang::Arabic) } else { None }
        }
        _ if c.is_ascii_alphabetic() || (c.is_alphabetic() && (c as u32) < 0x0250) => Some(Lang::English),
        _ => None,
    }
}

/// Removes what `say` would read as commands (`[[...]]`) or that cannot be spoken, and caps the
/// length.
pub fn clean(text: &str) -> String {
    let t = text.replace("[[", " ").replace("]]", " ");
    let t: String = t.chars().map(|c| if c.is_control() { ' ' } else { c }).take(MAX_CHARS).collect();
    t.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Cuts a line into runs of one language. Spaces, digits and punctuation stay with the run they
/// are in; a line with no letters at all is read in `fallback`.
pub fn split(text: &str, fallback: Lang) -> Vec<(Lang, String)> {
    let mut runs: Vec<(Lang, String)> = Vec::new();
    let mut pending = String::new(); // neutral characters before the first letter
    for c in text.chars() {
        match (script(c), runs.last_mut()) {
            (Some(l), Some((cur, buf))) if *cur == l => buf.push(c),
            (Some(l), _) => {
                // A new run takes the spaces and digits that ended the previous one (" 3 "), so a
                // number is read in the language that follows it; punctuation stays behind.
                let mut start = std::mem::take(&mut pending);
                if let Some((_, buf)) = runs.last_mut() {
                    let keep = buf.trim_end_matches(|ch: char| ch.is_whitespace() || ch.is_numeric()).len();
                    start.insert_str(0, &buf[keep..]);
                    buf.truncate(keep);
                }
                start.push(c);
                runs.push((l, start));
            }
            (None, Some((_, buf))) => buf.push(c),
            (None, None) => pending.push(c),
        }
    }
    if runs.is_empty() && !pending.trim().is_empty() {
        runs.push((fallback, pending));
    }
    runs.into_iter()
        .map(|(l, s)| (l, s.trim().to_string()))
        .filter(|(_, s)| !s.is_empty())
        .collect()
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SystemVoice {
    pub name: String,
    pub locale: String,
}

/// Reads `say -v ?`: "Majed               ar_001   # مرحبًا! اسمي ماجد."
pub fn parse_voices(out: &str) -> Vec<SystemVoice> {
    out.lines()
        .filter_map(|line| {
            let head = line.split(" #").next()?.trim_end();
            let (name, locale) = head.rsplit_once(char::is_whitespace)?;
            let name = name.trim();
            (!name.is_empty() && locale.contains('_')).then(|| SystemVoice { name: name.into(), locale: locale.into() })
        })
        .collect()
}

pub fn voices() -> Result<Vec<SystemVoice>, String> {
    let out = Command::new("say").args(["-v", "?"]).output().map_err(|e| format!("say: {e}"))?;
    Ok(parse_voices(&String::from_utf8_lossy(&out.stdout)))
}

/// What one line will be read with, from the settings.
#[derive(Debug, Clone, PartialEq)]
pub struct Plan {
    pub arabic: String,
    pub english: String,
    pub wpm: u32,
    pub volume: f64,
}

pub fn plan(values: &Map<String, Value>) -> Plan {
    let text = |id: &str, d: &str| values.get(id).and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or(d).to_string();
    let pct = |id: &str, d: f64, lo: f64, hi: f64| values.get(id).and_then(Value::as_f64).unwrap_or(d).clamp(lo, hi);
    Plan {
        arabic: text("voice.voiceArabic", "Majed"),
        english: text("voice.voiceEnglish", "Samantha"),
        wpm: (BASE_WPM * pct("voice.rate", 100.0, 50.0, 200.0) / 100.0).round() as u32,
        volume: pct("voice.volume", 100.0, 10.0, 100.0) / 100.0,
    }
}

/// What one turn has still to say. A streamed answer (T-347 S7v D part 2) keeps it open while
/// sentences arrive, so its reader waits between them instead of ending.
#[derive(Default)]
struct Line {
    runs: VecDeque<(Lang, String)>,
    /// More may come: the reader waits for it.
    open: bool,
    /// A reader thread serves this turn.
    reading: bool,
    plan: Option<Plan>,
}

/// A streamed answer that stops sending is closed after this long (the hub always closes it;
/// this only keeps a lost stream from holding the microphone shut).
const OPEN_WAIT: Duration = Duration::from_secs(30);

#[derive(Default)]
pub struct Speaker {
    /// Bumped by every new line and every stop: a reader whose number is old gives up.
    turn: AtomicU64,
    child: Mutex<Option<Child>>,
    /// A line is being read, between its runs and between a stream's sentences too.
    live: std::sync::atomic::AtomicBool,
    line: Mutex<Line>,
    more: Condvar,
}

impl Speaker {
    fn line(&self) -> MutexGuard<'_, Line> {
        self.line.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn stop(&self) {
        {
            let mut line = self.line();
            self.turn.fetch_add(1, Ordering::SeqCst);
            *line = Line::default();
            self.live.store(false, Ordering::SeqCst);
        }
        self.more.notify_all();
        self.kill();
    }

    /// Whether the eye is talking now (the wake word does not listen to it).
    pub fn is_speaking(&self) -> bool {
        self.live.load(Ordering::SeqCst)
    }

    /// A new turn: whatever was being said stops. `open` keeps it waiting for more.
    fn begin(&self, plan: Plan, open: bool) -> u64 {
        self.stop();
        let mut line = self.line();
        line.plan = Some(plan);
        line.open = open;
        self.turn.load(Ordering::SeqCst)
    }

    /// Adds runs to `turn` (nothing when it is over). True when a reader must start for it;
    /// `only_if_reading` adds nothing unless one already serves it.
    fn enqueue(&self, turn: u64, runs: Vec<(Lang, String)>, only_if_reading: bool) -> Enqueued {
        let mut line = self.line();
        if self.turn.load(Ordering::SeqCst) != turn || (only_if_reading && !line.reading) {
            return Enqueued::No;
        }
        if runs.is_empty() {
            return Enqueued::Added;
        }
        line.runs.extend(runs);
        self.more.notify_all();
        if line.reading {
            return Enqueued::Added;
        }
        line.reading = true;
        // Live before this returns: a caller that frees the microphone next must not see a gap.
        self.live.store(true, Ordering::SeqCst);
        Enqueued::StartReader
    }

    /// Nothing more comes for `turn`: its reader ends once the runs it has are said.
    fn close(&self, turn: u64) {
        let mut line = self.line();
        if self.turn.load(Ordering::SeqCst) == turn {
            line.open = false;
        }
        self.more.notify_all();
    }

    /// The next run of `turn`, waiting while it is open; None when the turn is over or said.
    fn next(&self, turn: u64) -> Option<(Lang, String)> {
        let mut line = self.line();
        loop {
            if self.turn.load(Ordering::SeqCst) != turn {
                return None;
            }
            if let Some(run) = line.runs.pop_front() {
                return Some(run);
            }
            if !line.open {
                line.reading = false;
                self.live.store(false, Ordering::SeqCst);
                return None;
            }
            let (next, waited) = self.more.wait_timeout(line, OPEN_WAIT).unwrap_or_else(|e| e.into_inner());
            line = next;
            if waited.timed_out() && line.runs.is_empty() {
                line.open = false;
            }
        }
    }

    /// A run failed: this reader ends, and the next sentence starts a new one.
    fn give_up(&self, turn: u64) {
        let mut line = self.line();
        if self.turn.load(Ordering::SeqCst) == turn {
            line.reading = false;
            line.runs.clear();
            self.live.store(false, Ordering::SeqCst);
        }
    }

    fn kill(&self) {
        if let Some(mut c) = self.child.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }

    /// Reads one run and waits for it; false when it was stopped or failed.
    fn read(&self, turn: u64, voice: &str, plan: &Plan, text: &str) -> bool {
        let spawned = Command::new("say")
            .args(["-v", voice, "-r", &plan.wpm.to_string(), "-f", "-"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
        let mut child = match spawned {
            Ok(c) => c,
            Err(e) => {
                log::line(&format!("speech: say: {e}"));
                return false;
            }
        };
        if let Some(mut stdin) = child.stdin.take() {
            let _ = write!(stdin, "[[volm {:.2}]] {text}", plan.volume);
        }
        self.wait(turn, child, "say")
    }

    /// Reads one run with an adopted voice; None when its server gave no audio, so that the
    /// Mac's own voice can say the line instead.
    fn read_remote(&self, turn: u64, remote: &Remote, plan: &Plan, text: &str) -> Option<bool> {
        let wav = match speech_remote::fetch(remote, text) {
            Ok(wav) => wav,
            Err(e) => {
                log::line(&format!("speech: adopted voice: {}", log::clean(&e, 120)));
                return None;
            }
        };
        // The request cannot be cut short, so a stop that came during it is read here.
        if self.turn.load(Ordering::SeqCst) != turn {
            return Some(false);
        }
        let path = std::env::temp_dir().join(format!("ocean-voice-{}-{turn}.wav", std::process::id()));
        if std::fs::write(&path, wav).is_err() {
            return None;
        }
        let spawned = Command::new("afplay")
            .args(["-v", &format!("{:.2}", plan.volume), "-r", &format!("{:.2}", f64::from(plan.wpm) / BASE_WPM)])
            .arg(&path)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
        let said = match spawned {
            Ok(child) => {
                let ended = self.wait(turn, child, "afplay");
                // Failed, not stopped: the Mac's own voice still has to say the line.
                (ended || self.turn.load(Ordering::SeqCst) != turn).then_some(ended)
            }
            Err(_) => None,
        };
        let _ = std::fs::remove_file(&path);
        said
    }

    /// Holds the child that is speaking until it ends or is stopped.
    fn wait(&self, turn: u64, mut child: Child, what: &str) -> bool {
        {
            let mut slot = self.child.lock().unwrap_or_else(|e| e.into_inner());
            if self.turn.load(Ordering::SeqCst) != turn {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
            *slot = Some(child);
        }
        loop {
            std::thread::sleep(Duration::from_millis(25));
            let mut slot = self.child.lock().unwrap_or_else(|e| e.into_inner());
            let Some(c) = slot.as_mut() else { return false }; // stopped
            match c.try_wait() {
                Ok(Some(status)) => {
                    slot.take();
                    if !status.success() {
                        log::line(&format!("speech: {what} exited {status}"));
                    }
                    return status.success() && self.turn.load(Ordering::SeqCst) == turn;
                }
                Ok(None) => {}
                Err(_) => {
                    slot.take();
                    return false;
                }
            }
        }
    }
}

#[derive(Debug, PartialEq)]
enum Enqueued {
    No,
    Added,
    StartReader,
}

/// Reads `turn`'s runs in order until it is over, said, or stopped.
fn spawn_reader(app: &AppHandle, turn: u64) {
    let app = app.clone();
    std::thread::spawn(move || {
        let speaker = app.state::<Speaker>();
        let _ = app.emit("speech-state", true);
        let plan = speaker.line().plan.clone().unwrap_or_else(|| plan(&Map::new()));
        // Asked once a turn, and only when an adopted voice is chosen.
        let listing = [&plan.arabic, &plan.english]
            .iter()
            .any(|v| v.starts_with(speech_remote::PREFIX))
            .then(|| app.state::<Arc<Hub>>().request("/voices", "GET", None).json);
        // One failure and the rest of the turn is the Mac's voice: a server that hangs would
        // otherwise hold every sentence for the whole timeout.
        let mut remote_failed = false;
        while let Some((lang, run)) = speaker.next(turn) {
            let (chosen, own) = match lang {
                Lang::Arabic => (&plan.arabic, "Majed"),
                Lang::English => (&plan.english, "Samantha"),
            };
            let remote = listing.as_ref().filter(|_| !remote_failed).and_then(|l| speech_remote::find(l, chosen));
            let voice = if chosen.starts_with(speech_remote::PREFIX) { own } else { chosen };
            let answered = remote.and_then(|r| {
                let said = speaker.read_remote(turn, &r, &plan, &run);
                remote_failed |= said.is_none();
                said
            });
            let said = answered.unwrap_or_else(|| speaker.read(turn, voice, &plan, &run));
            if !said {
                speaker.give_up(turn);
                break;
            }
        }
        // A newer line owns the state now; only the last one says it is quiet.
        if speaker.turn.load(Ordering::SeqCst) == turn && !speaker.is_speaking() {
            let _ = app.emit("speech-state", false);
        }
    });
}

/// Arabic letters mean an Arabic line: the voice for a line without letters.
pub fn lang_of(text: &str) -> Lang {
    if text.chars().any(|c| script(c) == Some(Lang::Arabic)) { Lang::Arabic } else { Lang::English }
}

/// Says a line aloud, replacing whatever is being said. Returns at once; reading runs on its own
/// thread.
pub fn speak(app: &AppHandle, text: &str, values: &Map<String, Value>, fallback: Lang) {
    let text = clean(text);
    let speaker = app.state::<Speaker>();
    if text.is_empty() {
        speaker.stop();
        return;
    }
    let turn = speaker.begin(plan(values), false);
    if speaker.enqueue(turn, split(&text, fallback), false) == Enqueued::StartReader {
        spawn_reader(app, turn);
    }
}

/// Says a line after what is being said now, in the same turn; when nothing is, like `speak`.
/// The rest of a streamed answer that its sentences did not cover.
pub fn speak_more(app: &AppHandle, text: &str, values: &Map<String, Value>, fallback: Lang) {
    let text = clean(text);
    if text.is_empty() {
        return;
    }
    let speaker = app.state::<Speaker>();
    let turn = speaker.turn.load(Ordering::SeqCst);
    if speaker.enqueue(turn, split(&text, fallback), true) == Enqueued::No {
        speak(app, &text, values, fallback);
    }
}

/// A streamed answer (T-347 S7v D part 2): stops what is being said and opens a turn that its
/// sentences join as they arrive. Close it with `stream_end`.
pub fn stream_begin(app: &AppHandle, values: &Map<String, Value>) -> u64 {
    app.state::<Speaker>().begin(plan(values), true)
}

/// One sentence of a streamed answer; nothing when its turn was stopped (the talk keys).
pub fn stream_push(app: &AppHandle, turn: u64, text: &str) {
    let text = clean(text);
    let speaker = app.state::<Speaker>();
    if speaker.enqueue(turn, split(&text, lang_of(&text)), false) == Enqueued::StartReader {
        spawn_reader(app, turn);
    }
}

pub fn stream_end(app: &AppHandle, turn: u64) {
    app.state::<Speaker>().close(turn);
}

/// Stops speaking and tells the eye (the talk keys, the wake word, quitting).
pub fn silence(app: &AppHandle) {
    app.state::<Speaker>().stop();
    let _ = app.emit("speech-state", false);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn langs(text: &str) -> Vec<(Lang, &str)> {
        // Leaks are fine in a test: it keeps the assertions short.
        split(text, Lang::English).into_iter().map(|(l, s)| (l, &*Box::leak(s.into_boxed_str()))).collect()
    }

    #[test]
    fn one_language_is_one_run() {
        assert_eq!(langs("Two items need you."), vec![(Lang::English, "Two items need you.")]);
        assert_eq!(langs("عدك شغلتين تنتظرك."), vec![(Lang::Arabic, "عدك شغلتين تنتظرك.")]);
    }

    #[test]
    fn mixed_lines_are_cut_by_script() {
        assert_eq!(
            langs("افتح Obsidian هسه"),
            vec![(Lang::Arabic, "افتح"), (Lang::English, "Obsidian"), (Lang::Arabic, "هسه")]
        );
        assert_eq!(
            langs("The run فشل, check it."),
            vec![(Lang::English, "The run"), (Lang::Arabic, "فشل,"), (Lang::English, "check it.")]
        );
    }

    #[test]
    fn numbers_go_with_the_words_that_follow() {
        assert_eq!(langs("عدك 3 tasks"), vec![(Lang::Arabic, "عدك"), (Lang::English, "3 tasks")]);
        assert_eq!(langs("3 مهام"), vec![(Lang::Arabic, "3 مهام")]);
    }

    #[test]
    fn no_letters_reads_in_the_fallback() {
        assert_eq!(split("42 !", Lang::Arabic), vec![(Lang::Arabic, "42 !".to_string())]);
        assert!(split("   ", Lang::Arabic).is_empty());
    }

    #[test]
    fn clean_drops_say_commands_and_controls() {
        assert_eq!(clean("hi [[rate 900]] there\n\tnow"), "hi rate 900 there now");
        assert_eq!(clean(&"a".repeat(2000)).len(), MAX_CHARS);
    }

    #[test]
    fn voices_are_parsed_from_say() {
        let out = "Majed               ar_001   # مرحبًا! اسمي ماجد.\n\
                   Eddy (English (US)) en_US    # Hello! My name is Eddy.\n\
                   junk line\n";
        assert_eq!(
            parse_voices(out),
            vec![
                SystemVoice { name: "Majed".into(), locale: "ar_001".into() },
                SystemVoice { name: "Eddy (English (US))".into(), locale: "en_US".into() },
            ]
        );
    }

    #[test]
    fn plan_reads_settings_with_defaults_and_limits() {
        let none = Map::new();
        assert_eq!(plan(&none), Plan { arabic: "Majed".into(), english: "Samantha".into(), wpm: 175, volume: 1.0 });
        let v = json!({ "voice.voiceArabic": "Tarik", "voice.rate": 500, "voice.volume": 40 });
        let p = plan(v.as_object().unwrap());
        assert_eq!((p.arabic.as_str(), p.wpm, p.volume), ("Tarik", 350, 0.4));
    }

    fn run(text: &str) -> Vec<(Lang, String)> {
        vec![(Lang::English, text.to_string())]
    }

    #[test]
    fn a_streamed_turn_waits_for_sentences_and_ends_when_closed() {
        let s = Speaker::default();
        let turn = s.begin(plan(&Map::new()), true);
        assert!(!s.is_speaking());
        assert_eq!(s.enqueue(turn, run("One."), false), Enqueued::StartReader);
        assert!(s.is_speaking());
        assert_eq!(s.enqueue(turn, run("Two."), false), Enqueued::Added);
        assert_eq!(s.next(turn), Some((Lang::English, "One.".into())));
        assert_eq!(s.next(turn), Some((Lang::English, "Two.".into())));
        // Open and empty: the reader waits; a sentence from another thread wakes it.
        std::thread::scope(|scope| {
            scope.spawn(|| {
                std::thread::sleep(Duration::from_millis(30));
                s.enqueue(turn, run("Three."), false);
            });
            assert_eq!(s.next(turn), Some((Lang::English, "Three.".into())));
        });
        assert!(s.is_speaking(), "still live between sentences");
        s.close(turn);
        assert_eq!(s.next(turn), None);
        assert!(!s.is_speaking());
        // The rest of the answer after it was all said: no reader, so the caller speaks anew.
        assert_eq!(s.enqueue(turn, run("Rest."), true), Enqueued::No);
    }

    #[test]
    fn a_stopped_turn_takes_nothing_more_and_wakes_its_reader() {
        let s = Speaker::default();
        let turn = s.begin(plan(&Map::new()), true);
        assert_eq!(s.enqueue(turn, run("One."), false), Enqueued::StartReader);
        assert_eq!(s.next(turn), Some((Lang::English, "One.".into())));
        std::thread::scope(|scope| {
            scope.spawn(|| {
                std::thread::sleep(Duration::from_millis(30));
                s.stop();
            });
            assert_eq!(s.next(turn), None);
        });
        assert!(!s.is_speaking());
        assert_eq!(s.enqueue(turn, run("Late."), false), Enqueued::No);
        assert_eq!(s.enqueue(turn, run("Late."), true), Enqueued::No);
    }

    #[test]
    fn more_joins_a_turn_that_is_being_read() {
        let s = Speaker::default();
        let turn = s.begin(plan(&Map::new()), false);
        assert_eq!(s.enqueue(turn, run("Answer."), false), Enqueued::StartReader);
        assert_eq!(s.enqueue(turn, run("Press Approve."), true), Enqueued::Added);
        assert_eq!(s.next(turn), Some((Lang::English, "Answer.".into())));
        assert_eq!(s.next(turn), Some((Lang::English, "Press Approve.".into())));
        assert_eq!(s.next(turn), None);
    }

    #[test]
    fn lang_of_follows_arabic_letters() {
        assert_eq!(lang_of("عدك 3 tasks"), Lang::Arabic);
        assert_eq!(lang_of("3 tasks."), Lang::English);
    }
}
