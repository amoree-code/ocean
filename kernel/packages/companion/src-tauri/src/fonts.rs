//! Installed font families, for the font pickers in Settings. The web view's `queryLocalFonts`
//! is not available in the macOS web view here (the log says so), so Rust asks the system:
//! `NSFontManager` through `osascript -l JavaScript`, no extra dependency. The answer is cached
//! for the life of the app. Other platforms return an empty list and the field stays free text.
use std::sync::OnceLock;

const MAX_FAMILIES: usize = 1000;
static CACHE: OnceLock<Vec<String>> = OnceLock::new();

/// A JSON array of family names in, a clean sorted list out: no hidden system faces (those start
/// with a dot), no control characters, no duplicates, bounded length and count.
pub fn parse(text: &str) -> Vec<String> {
    let Ok(names) = serde_json::from_str::<Vec<String>>(text) else {
        return Vec::new();
    };
    let mut clean: Vec<String> = names
        .into_iter()
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty() && n.len() <= 120 && !n.starts_with('.') && !n.chars().any(char::is_control))
        .collect();
    clean.sort_by_key(|n| n.to_lowercase());
    clean.dedup_by_key(|n| n.to_lowercase());
    clean.truncate(MAX_FAMILIES);
    clean
}

#[cfg(target_os = "macos")]
fn query() -> Vec<String> {
    use std::process::Command;
    use std::sync::mpsc;
    use std::time::Duration;
    const SCRIPT: &str = "ObjC.import('AppKit'); \
        JSON.stringify(ObjC.deepUnwrap($.NSFontManager.sharedFontManager.availableFontFamilies))";
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let out = Command::new("/usr/bin/osascript").args(["-l", "JavaScript", "-e", SCRIPT]).output();
        let _ = tx.send(out);
    });
    match rx.recv_timeout(Duration::from_secs(8)) {
        Ok(Ok(out)) if out.status.success() => parse(&String::from_utf8_lossy(&out.stdout)),
        _ => Vec::new(),
    }
}

#[cfg(not(target_os = "macos"))]
fn query() -> Vec<String> {
    Vec::new()
}

pub fn list() -> Vec<String> {
    CACHE.get_or_init(query).clone()
}

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn keeps_clean_sorted_case_insensitively_unique_families() {
        let got = parse(r#"["Zapfino","Arial",".SF NS","arial","Arial","","Bad\u0007Name"]"#);
        assert_eq!(got, vec!["Arial", "Zapfino"]);
    }

    #[test]
    fn anything_that_is_not_a_string_array_is_empty() {
        assert!(parse("not json").is_empty());
        assert!(parse(r#"{"a":1}"#).is_empty());
        assert!(parse(r#"[1,2]"#).is_empty());
    }
}
