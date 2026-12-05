//! English work words heard inside Arabic speech, written back in Latin letters.
//!
//! The Arabic pack keeps every word of a mixed line ("سوي deploy للـ staging") but writes most of
//! the English ones in Arabic letters ("سوي ديپلوي للستيجينغ"). Other packs keep the Latin and
//! drop words instead (T-347 E, 2026-12-05), so the fix is here, after the Arabic pass: a word
//! from a short list of work terms is matched by its consonants and put back in Latin.
//!
//! Most Arabic words have three consonants, so a three-consonant match is trusted only where an
//! English word is expected: after a separate "ال" (the pack writes it apart only before a foreign
//! word: "ال بيلد"), or in a word with a letter Arabic does not use (پ ڤ: "ديپلوي"). An attached
//! "ال" is no sign ("البلد" is "the country"). Four and more are trusted anywhere; short words
//! need an exact spelling from `SPELLED`.

/// The terms, in the form they are written back.
const TERMS: &[&str] = &[
    "agent", "agents", "approve", "avatar", "backup", "branch", "budget", "build", "bug", "bugs", "checks",
    "commit", "cost", "dashboard", "deadline", "deploy", "design", "download", "email", "error",
    "errors", "feature", "GitHub", "issue", "issues", "Jira", "logs", "main", "meeting", "merge",
    "notification", "notifications", "pipeline", "profile", "project", "pull request", "push", "release",
    "report", "request", "review", "server", "settings", "Slack", "sprint", "staging", "task",
    "tasks", "test", "tests", "ticket", "token", "update", "upload",
];

/// Spellings too short or too close to Arabic words to match by consonants, normalized.
const SPELLED: &[(&str, &str)] = &[
    ("ايرر", "error"),
    ("ارور", "error"),
    ("ايرور", "error"),
    ("جيرا", "Jira"),
    ("بي ار", "PR"),
    ("في ار", "PR"),
    ("بيار", "PR"),
    ("ابروف", "approve"),
    ("مرج", "merge"),
    ("ميرج", "merge"),
    ("بوش", "push"),
    ("تكت", "ticket"),
    ("لوجز", "logs"),
    ("بيلد", "build"),
    ("تشاكس", "checks"),
    ("تيست", "test"),
    ("تيستس", "tests"),
    ("تشيكس", "checks"),
    ("لوگز", "logs"),
    ("تيكت", "ticket"),
];

/// English heard wrong inside an Arabic line, in Latin already.
const PHRASES: &[(&str, &str)] = &[("full request", "pull request"), ("pull requests", "pull requests")];

/// Arabic letters to rough Latin consonants. Vowel letters, hamza, ayn and h-sounds drop out,
/// as they do in `english_key`.
fn arabic_key(word: &str) -> String {
    let mut out = String::new();
    let chars: Vec<char> = word.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        // "تش" is "ch".
        if c == 'ت' && chars.get(i + 1) == Some(&'ش') {
            out.push('S');
            i += 2;
            continue;
        }
        let k = match c {
            'ب' | 'پ' => 'b',
            'ت' | 'ط' => 't',
            'ث' | 'س' | 'ص' | 'ز' | 'ذ' | 'ظ' => 's',
            'ج' | 'غ' | 'گ' | 'ك' | 'ق' | 'ک' | 'خ' => {
                // ج غ گ are g; ك ق خ are k.
                if matches!(c, 'ج' | 'غ' | 'گ') { 'g' } else { 'k' }
            }
            'چ' | 'ش' => 'S',
            'د' | 'ض' => 'd',
            'ر' => 'r',
            'ف' | 'ڤ' => 'f',
            'ل' => 'l',
            'م' => 'm',
            'ن' => 'n',
            _ => {
                i += 1;
                continue;
            }
        };
        if !out.ends_with(k) {
            out.push(k);
        }
        i += 1;
    }
    out
}

/// English spelling to the same rough consonants.
fn english_key(word: &str) -> String {
    let w: Vec<char> = word.to_lowercase().chars().filter(|c| c.is_ascii_alphabetic()).collect();
    let mut out = String::new();
    let mut i = 0;
    while i < w.len() {
        let (c, next) = (w[i], w.get(i + 1).copied());
        let (k, step) = match (c, next) {
            ('p', Some('h')) => (Some('f'), 2),
            ('c', Some('k')) => (Some('k'), 2),
            ('c', Some('h')) | ('s', Some('h')) => (Some('S'), 2),
            ('t', Some('h')) => (Some('t'), 2),
            ('q', Some('u')) => (Some('k'), 2),
            ('c', Some('e' | 'i' | 'y')) => (Some('s'), 1),
            ('c' | 'k' | 'q', _) => (Some('k'), 1),
            ('g' | 'j', _) => (Some('g'), 1),
            ('p' | 'b', _) => (Some('b'), 1),
            ('v' | 'f', _) => (Some('f'), 1),
            ('s' | 'z', _) => (Some('s'), 1),
            ('x', _) => {
                out.push('k');
                (Some('s'), 1)
            }
            ('d' | 't' | 'l' | 'm' | 'n' | 'r', _) => (Some(c), 1),
            _ => (None, 1),
        };
        if let Some(k) = k
            && !out.ends_with(k)
        {
            out.push(k);
        }
        i += step;
    }
    out
}

/// Lowercase-free Arabic letters only, one alef, no diacritics or tatweel.
fn normalize(word: &str) -> String {
    crate::wake::normalize_token(word)
}

fn is_arabic(word: &str) -> bool {
    word.chars().any(|c| ('\u{0600}'..='\u{06FF}').contains(&c))
}

/// The term this Arabic-letter word stands for. `after_al`: an English word is expected here.
fn term_for(word: &str, after_al: bool) -> Option<&'static str> {
    let n = normalize(word);
    if let Some((_, t)) = SPELLED.iter().find(|(s, _)| *s == n) {
        return Some(t);
    }
    let key = arabic_key(&n);
    let len = key.chars().count();
    let foreign = n.contains(['پ', 'ڤ']);
    if len < 3 || (len == 3 && !after_al && !foreign) {
        return None;
    }
    // A loanword is written with its vowels ("ريبورت"); a four-consonant Arabic word often has
    // none ("بضغطة" came out as "budget").
    if len == 4 && !after_al && !foreign && !n.contains(['ا', 'و', 'ي']) {
        return None;
    }
    // A long word may be one consonant off ("ميلينغ" for meeting) where an English word is
    // expected; elsewhere it must match.
    let slack = usize::from(after_al && len >= 4);
    let mut best: Option<(&str, usize)> = None;
    for t in TERMS {
        let d = distance(&key, &english_key(t));
        if d <= slack && best.is_none_or(|(_, bd)| d < bd) {
            best = Some((t, d));
        }
    }
    best.map(|(t, _)| t)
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

/// Splits leading and trailing punctuation off a word.
fn split_punct(word: &str) -> (&str, &str, &str) {
    let is_p = |c: char| !c.is_alphanumeric();
    let start = word.len() - word.trim_start_matches(is_p).len();
    let core = word[start..].trim_end_matches(is_p);
    (&word[..start], core, &word[start + core.len()..])
}

/// Attached "the" forms, longest first: what goes before a Latin word as "للـ".
const AL_PREFIXES: &[&str] = &["وال", "بال", "فال", "لل", "ال"];

/// The line with English work words put back in Latin. Arabic words are left as they are.
pub fn latin_terms(text: &str) -> String {
    respell(text).0
}

/// `latin_terms`, with each change (word heard, word written) for the corpus check.
fn respell(text: &str) -> (String, Vec<(String, String)>) {
    let mut changes = Vec::new();
    let mut line = text.to_string();
    for (from, to) in PHRASES {
        line = replace_ci(&line, from, to);
    }
    let words: Vec<&str> = line.split_whitespace().collect();
    let mut out: Vec<String> = Vec::with_capacity(words.len());
    let mut i = 0;
    while i < words.len() {
        let (pre, core, post) = split_punct(words[i]);
        let prev_al = i > 0 && {
            let p = normalize(words[i - 1]);
            p == "ال" || p == "لل" || p == "بال"
        };
        // Two-word spellings ("بي ار").
        if let Some(next) = words.get(i + 1) {
            let (_, ncore, npost) = split_punct(next);
            let two = format!("{} {}", normalize(core), normalize(ncore));
            if let Some((_, t)) = SPELLED.iter().find(|(s, _)| *s == two) {
                changes.push((format!("{} {}", words[i], next), t.to_string()));
                out.push(format!("{pre}{t}{npost}"));
                i += 2;
                continue;
            }
        }
        if !is_arabic(core) {
            out.push(words[i].to_string());
            i += 1;
            continue;
        }
        // An attached "و" (and) stays: "وسيرفر" is "و server".
        let (and, bare) = match core.strip_prefix('و') {
            Some(rest) if rest.chars().count() >= 3 && term_for(rest, prev_al).is_some() => ("و ", rest),
            _ => ("", core),
        };
        if let Some(t) = term_for(bare, prev_al) {
            changes.push((words[i].to_string(), format!("{and}{t}")));
            out.push(format!("{pre}{and}{t}{post}"));
            i += 1;
            continue;
        }
        // An attached "ال": "للستيجنگ" is "للـ staging".
        let n = normalize(core);
        let attached = AL_PREFIXES.iter().find_map(|p| {
            let rest = n.strip_prefix(p)?;
            (rest.chars().count() >= 3).then(|| term_for(rest, false).map(|t| (*p, t)))?
        });
        match attached {
            Some((p, t)) => {
                changes.push((words[i].to_string(), format!("{p}ـ {t}")));
                out.push(format!("{pre}{p}ـ {t}{post}"));
            }
            None => out.push(words[i].to_string()),
        }
        i += 1;
    }
    (out.join(" "), changes)
}

/// Case-insensitive replace of whole words (ASCII).
fn replace_ci(text: &str, from: &str, to: &str) -> String {
    let lower = text.to_lowercase();
    let mut out = String::new();
    let mut last = 0;
    for (at, _) in lower.match_indices(from) {
        let before_ok = at == 0 || !lower[..at].ends_with(|c: char| c.is_alphanumeric());
        let after_ok = !lower[at + from.len()..].starts_with(|c: char| c.is_alphanumeric());
        if before_ok && after_ok && at >= last {
            out.push_str(&text[last..at]);
            out.push_str(to);
            last = at + from.len();
        }
    }
    out.push_str(&text[last..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_keys_meet() {
        assert_eq!(arabic_key("ديپلوي"), english_key("deploy"));
        assert_eq!(arabic_key("ستيجينغ"), english_key("staging"));
        assert_eq!(arabic_key("ريبورت"), english_key("report"));
        assert_eq!(arabic_key("تشاكس"), english_key("checks"));
        assert_eq!(arabic_key("لوجز"), english_key("logs"));
    }

    #[test]
    fn english_words_come_back_in_latin() {
        assert_eq!(latin_terms("سوي. ديپلوي. للستيجنگ بعد ما يخلص ال بيلد."), "سوي. deploy. للـ staging بعد ما يخلص ال build.");
        assert_eq!(latin_terms("سند ريبورت. بس قبلها خليني، شوفه."), "سند report. بس قبلها خليني، شوفه.");
        assert_eq!(latin_terms("شوف ال full request الجديد"), "شوف ال pull request الجديد");
        assert_eq!(latin_terms("سوي، مرج، لول، في آر، بعد"), "سوي، merge، لول، PR، بعد");
        assert_eq!(latin_terms("أكو، إيرر، بل، لوجز، من الصبح."), "أكو، error، بل، logs، من الصبح.");
        assert_eq!(latin_terms("السيرفر وسيرفر ثاني"), "الـ server و server ثاني");
        assert_eq!(latin_terms("إلى نجاح التيست."), "إلى نجاح الـ test.");
    }

    #[test]
    fn arabic_words_stay() {
        for line in ["ذكرني باچر الصبح أتصل بأحمد.", "رجعنا من البلد", "شكد صرفنا على الخدمة هذا الشهر؟", "مرتبط بالمشروع", "بضغطة وحدة", "بس جانت غير واضحة"] {
            assert_eq!(latin_terms(line), line);
        }
    }

    /// Every word changed in a file of Arabic lines: a check for Arabic words taken for English.
    /// OCEAN_RESPELL_CORPUS=<file> cargo test --lib respell_corpus -- --ignored --nocapture
    #[test]
    #[ignore]
    fn respell_corpus() {
        let text = std::fs::read_to_string(std::env::var("OCEAN_RESPELL_CORPUS").unwrap()).unwrap();
        let (mut lines, mut changed) = (0, 0);
        for line in text.lines() {
            lines += 1;
            let (_, diff) = respell(line);
            if !diff.is_empty() {
                changed += 1;
            }
            for (from, to) in diff {
                println!("changed | {from} -> {to}");
            }
        }
        println!("summary | {changed} of {lines} lines changed");
    }
}
