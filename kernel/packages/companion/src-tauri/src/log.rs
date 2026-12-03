//! A small size-capped log file in the app log folder. It never receives a token: callers pass
//! only states, ports and short messages.
use std::io::Write;
use std::path::PathBuf;
use std::sync::OnceLock;

const MAX_BYTES: u64 = 512 * 1024;
static FILE: OnceLock<PathBuf> = OnceLock::new();

pub fn init(dir: PathBuf) {
    let _ = std::fs::create_dir_all(&dir);
    let _ = FILE.set(dir.join("companion.log"));
}

/// Collapses control characters and cuts the line, so a message from the webview cannot forge
/// log lines or flood the file.
pub fn clean(text: &str, max: usize) -> String {
    text.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(max)
        .collect()
}

pub fn line(text: &str) {
    let Some(path) = FILE.get() else { return };
    if std::fs::metadata(path).map(|m| m.len()).unwrap_or(0) > MAX_BYTES {
        let _ = std::fs::rename(path, path.with_extension("log.1"));
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{} {}", stamp(), clean(text, 400));
    }
}

fn stamp() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("[{secs}]")
}

#[cfg(test)]
mod tests {
    use super::clean;

    #[test]
    fn clean_removes_control_characters_and_cuts() {
        assert_eq!(clean("a\nb\r\tc", 10), "a b  c");
        assert_eq!(clean("abcdef", 3), "abc");
    }
}
