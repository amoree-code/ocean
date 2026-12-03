//! The API token lives in the macOS keychain (service `ocean-api`, account `ocean`). Only Rust
//! reads it: the webview never receives it and nothing here logs it.
use std::process::Command;

pub fn read_token() -> Option<String> {
    let out = Command::new("/usr/bin/security")
        .args(["find-generic-password", "-s", "ocean-api", "-a", "ocean", "-w"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    parse(&String::from_utf8_lossy(&out.stdout))
}

fn parse(stdout: &str) -> Option<String> {
    let token = stdout.trim();
    (!token.is_empty()).then(|| token.to_string())
}

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn trims_and_rejects_empty() {
        assert_eq!(parse("abc\n"), Some("abc".to_string()));
        assert_eq!(parse("  \n"), None);
    }
}
