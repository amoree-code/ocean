//! Start on login (macOS): a LaunchAgent plist in `~/Library/LaunchAgents`. launchd reads it at
//! the next login, so nothing is loaded or run now. No extra dependency, no shell-out.
//!
//! The functions take the folder as an argument so tests use a scratch directory and never
//! touch the real one.
use std::path::{Path, PathBuf};

pub const LABEL: &str = "iq.starsphere.ocean.companion";

fn xml_escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

pub fn plist_text(exe: &Path) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
         <plist version=\"1.0\">\n\
         <dict>\n\
         \t<key>Label</key>\n\t<string>{LABEL}</string>\n\
         \t<key>ProgramArguments</key>\n\t<array>\n\t\t<string>{}</string>\n\t</array>\n\
         \t<key>RunAtLoad</key>\n\t<true/>\n\
         \t<key>ProcessType</key>\n\t<string>Interactive</string>\n\
         </dict>\n\
         </plist>\n",
        xml_escape(&exe.to_string_lossy())
    )
}

pub fn agent_path(agents_dir: &Path) -> PathBuf {
    agents_dir.join(format!("{LABEL}.plist"))
}

pub fn agents_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|home| PathBuf::from(home).join("Library/LaunchAgents"))
}

/// Whether the login item exists on disk right now (read back, not the stored setting).
pub fn is_enabled(agents_dir: &Path) -> bool {
    agent_path(agents_dir).is_file()
}

/// A build output (`target/debug`, `target/release`, `target/bundle`), not an installed app.
/// Pointing the login item at one makes macOS announce a new background item on every switch.
pub fn is_build_output(exe: &Path) -> bool {
    exe.components().any(|part| part.as_os_str() == "target")
}

/// Writes or removes the plist so it matches `enabled`. Idempotent; a missing file on disable
/// is fine.
pub fn set(agents_dir: &Path, exe: &Path, enabled: bool) -> Result<(), String> {
    let path = agent_path(agents_dir);
    if enabled {
        std::fs::create_dir_all(agents_dir).map_err(|e| e.to_string())?;
        let text = plist_text(exe);
        if std::fs::read_to_string(&path).ok().as_deref() == Some(text.as_str()) {
            return Ok(());
        }
        let tmp = path.with_extension("plist.tmp");
        std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
    } else {
        match std::fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("companion-autostart-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn plist_runs_the_exe_at_load_and_escapes_it() {
        let text = plist_text(Path::new("/Apps/Ocean & Co/<x>"));
        assert!(text.contains("<string>/Apps/Ocean &amp; Co/&lt;x&gt;</string>"));
        assert!(text.contains("<key>RunAtLoad</key>\n\t<true/>"));
        assert!(text.contains(LABEL));
    }

    #[test]
    fn a_build_output_is_told_apart_from_an_installed_app() {
        assert!(is_build_output(Path::new("/src/companion/src-tauri/target/bundle/Ocean.app/Contents/MacOS/ocean-companion")));
        assert!(!is_build_output(Path::new("/Applications/Ocean.app/Contents/MacOS/ocean-companion")));
    }

    #[test]
    fn enable_writes_disable_removes_and_both_are_idempotent() {
        let dir = scratch("toggle");
        let exe = Path::new("/Applications/Ocean.app/Contents/MacOS/ocean-companion");
        set(&dir, exe, true).unwrap();
        set(&dir, exe, true).unwrap();
        assert!(agent_path(&dir).exists());
        assert!(is_enabled(&dir));
        assert!(std::fs::read_to_string(agent_path(&dir)).unwrap().contains("ocean-companion"));
        set(&dir, exe, false).unwrap();
        set(&dir, exe, false).unwrap();
        assert!(!agent_path(&dir).exists());
        assert!(!is_enabled(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
