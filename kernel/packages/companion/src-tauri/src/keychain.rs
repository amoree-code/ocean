//! The API token. Where the service keeps it depends on the OS (T-344 3d, `token-store.ts`): the
//! macOS keychain (service `ocean-api`, account `ocean`), libsecret on Linux, and on every OS the
//! 0600 file `bridge/state/api-token` when there is no keychain or it held nothing. This reads the
//! same places in the same order. Only Rust reads it: the webview never receives it and nothing
//! here logs it.
use std::path::Path;
#[cfg(any(target_os = "macos", target_os = "linux"))]
use std::process::Command;

use crate::discovery;

pub fn read_token() -> Option<String> {
    from_keychain().or_else(|| from_file(&discovery::ocean_root().join("bridge/state/api-token")))
}

#[cfg(target_os = "macos")]
fn from_keychain() -> Option<String> {
    let out = Command::new("/usr/bin/security")
        .args(["find-generic-password", "-s", "ocean-api", "-a", "ocean", "-w"])
        .output()
        .ok()?;
    out.status.success().then(|| parse(&String::from_utf8_lossy(&out.stdout))).flatten()
}

#[cfg(target_os = "linux")]
fn from_keychain() -> Option<String> {
    let out = Command::new("secret-tool")
        .args(["lookup", "service", "ocean-api", "account", "ocean"])
        .output()
        .ok()?;
    out.status.success().then(|| parse(&String::from_utf8_lossy(&out.stdout))).flatten()
}

// Windows has no keychain here: the service keeps the token in the file.
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn from_keychain() -> Option<String> {
    None
}

fn from_file(path: &Path) -> Option<String> {
    parse(&std::fs::read_to_string(path).ok()?)
}

fn parse(stdout: &str) -> Option<String> {
    let token = stdout.trim();
    (!token.is_empty()).then(|| token.to_string())
}

#[cfg(test)]
mod tests {
    use super::{from_file, parse};

    #[test]
    fn trims_and_rejects_empty() {
        assert_eq!(parse("abc\n"), Some("abc".to_string()));
        assert_eq!(parse("  \n"), None);
    }

    #[test]
    fn reads_the_token_file_the_service_writes() {
        let dir = std::env::temp_dir().join(format!("companion-token-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("api-token");
        std::fs::write(&file, "from-file\n").unwrap();
        assert_eq!(from_file(&file), Some("from-file".to_string()));
        std::fs::write(&file, "\n").unwrap();
        assert_eq!(from_file(&file), None);
        assert_eq!(from_file(&dir.join("missing")), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
