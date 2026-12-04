//! Speaking (T-347 S7v): the eye says its bubbles aloud with the Mac's own voices.
//!
//! - The system voices run on this Mac through `say`; nothing is downloaded and nothing is sent
//!   to Apple. Arabic defaults to Majed, English to Samantha (S7v-0: ~0.8 s and ~0.9 s to speak).
//! - A line that mixes Arabic and English is cut into runs by script, and each run is read by its
//!   own voice, in order.
//! - A new line or the talk keys stop whatever is being said.
//! - A heavier Iraqi voice (Habibi) comes later as a pack; this module is the chain's first link.
use crate::log;
use serde::Serialize;
use serde_json::{Map, Value};
use std::io::Write;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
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

#[derive(Default)]
pub struct Speaker {
    /// Bumped by every new line and every stop: a reader whose number is old gives up.
    turn: AtomicU64,
    child: Mutex<Option<Child>>,
    /// A line is being read, between its runs too.
    live: std::sync::atomic::AtomicBool,
}

impl Speaker {
    pub fn stop(&self) {
        self.turn.fetch_add(1, Ordering::SeqCst);
        self.live.store(false, Ordering::SeqCst);
        self.kill();
    }

    /// Whether the eye is talking now (the wake word does not listen to it).
    pub fn is_speaking(&self) -> bool {
        self.live.load(Ordering::SeqCst)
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
                        log::line(&format!("speech: say exited {status} (voice {voice})"));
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

/// Says a line aloud, replacing whatever is being said. Returns at once; reading runs on its own
/// thread.
pub fn speak(app: &AppHandle, text: &str, values: &Map<String, Value>, fallback: Lang) {
    let text = clean(text);
    let speaker = app.state::<Speaker>();
    speaker.stop();
    if text.is_empty() {
        return;
    }
    let turn = speaker.turn.load(Ordering::SeqCst);
    let plan = plan(values);
    let runs = split(&text, fallback);
    // Live before this returns: a caller that frees the microphone next must not see a gap.
    speaker.live.store(true, Ordering::SeqCst);
    let app = app.clone();
    std::thread::spawn(move || {
        let speaker = app.state::<Speaker>();
        let _ = app.emit("speech-state", true);
        for (lang, run) in runs {
            let voice = match lang {
                Lang::Arabic => &plan.arabic,
                Lang::English => &plan.english,
            };
            if !speaker.read(turn, voice, &plan, &run) {
                break;
            }
        }
        // A newer line owns the state now; only the last one says it is quiet.
        if speaker.turn.load(Ordering::SeqCst) == turn {
            speaker.live.store(false, Ordering::SeqCst);
            let _ = app.emit("speech-state", false);
        }
    });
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
}
