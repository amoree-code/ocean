//! Where the local Ocean API listens. The service writes `{ port, pid, startedAt }` to
//! `bridge/state/api.json` under the workspace root; the file is read again on every connect
//! because the service may have restarted on another port.
use serde_json::Value;
use std::path::PathBuf;

pub const DEFAULT_PORT: u16 = 4747;

/// The user's home folder: `HOME`, or `USERPROFILE` where there is no `HOME` (Windows).
pub fn home_dir() -> PathBuf {
    ["HOME", "USERPROFILE"]
        .iter()
        .find_map(|name| std::env::var_os(name).filter(|v| !v.is_empty()))
        .map(PathBuf::from)
        .unwrap_or_default()
}

/// The workspace root: `OCEAN_ROOT` when set, otherwise `~/ocean`.
pub fn ocean_root() -> PathBuf {
    if let Some(root) = std::env::var_os("OCEAN_ROOT").filter(|v| !v.is_empty()) {
        return PathBuf::from(root);
    }
    home_dir().join("ocean")
}

pub fn parse_port(text: &str) -> Option<u16> {
    let value: Value = serde_json::from_str(text).ok()?;
    u16::try_from(value.get("port")?.as_u64()?)
        .ok()
        .filter(|port| *port > 0)
}

pub fn api_json_exists() -> bool {
    ocean_root().join("bridge/state/api.json").is_file()
}

/// The real service's port from `api.json`, when the file is there and valid.
pub fn real_port() -> Option<u16> {
    std::fs::read_to_string(ocean_root().join("bridge/state/api.json"))
        .ok()
        .and_then(|text| parse_port(&text))
}

/// Where calls go: the test target when one is set (debug builds only), else the real service.
pub fn port() -> u16 {
    match test_target() {
        Some(target) => target.port,
        None => real_port().unwrap_or(DEFAULT_PORT),
    }
}

/// A fixture service to talk to instead of the real one (T-347 S6). Debug builds only: a release
/// build has no way to point the app anywhere else.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TestTarget {
    pub port: u16,
    pub token: String,
}

/// Reads `OCEAN_COMPANION_TEST_PORT` and `OCEAN_COMPANION_TEST_TOKEN`. Refused (None, logged once
/// by the caller) when the port is the real service's: a test must never reach it.
#[cfg(debug_assertions)]
pub fn test_target() -> Option<TestTarget> {
    let port = std::env::var("OCEAN_COMPANION_TEST_PORT").ok()?;
    let token = std::env::var("OCEAN_COMPANION_TEST_TOKEN").ok()?;
    checked_target(&port, token, real_port())
}

#[cfg(not(debug_assertions))]
pub fn test_target() -> Option<TestTarget> {
    None
}

/// Whether the variables were set but refused, for one clear log line at start.
#[cfg(debug_assertions)]
pub fn test_target_refused() -> bool {
    std::env::var_os("OCEAN_COMPANION_TEST_PORT").is_some() && test_target().is_none()
}

#[cfg(not(debug_assertions))]
pub fn test_target_refused() -> bool {
    false
}

/// The guard: a valid port that is neither the real service's port nor the default one, and a
/// non-empty token.
pub fn checked_target(port: &str, token: String, real: Option<u16>) -> Option<TestTarget> {
    let port: u16 = port.trim().parse().ok().filter(|p| *p > 0)?;
    if port == DEFAULT_PORT || Some(port) == real || token.trim().is_empty() {
        return None;
    }
    Some(TestTarget { port, token })
}

#[cfg(test)]
mod tests {
    use super::{DEFAULT_PORT, TestTarget, checked_target, parse_port};

    #[test]
    fn reads_the_port_from_api_json() {
        assert_eq!(parse_port(r#"{"port":4800,"pid":1}"#), Some(4800));
    }

    #[test]
    fn rejects_bad_ports() {
        assert_eq!(parse_port(r#"{"port":0}"#), None);
        assert_eq!(parse_port(r#"{"port":70000}"#), None);
        assert_eq!(parse_port(r#"{"port":"4747"}"#), None);
        assert_eq!(parse_port("not json"), None);
        assert_eq!(DEFAULT_PORT, 4747);
    }

    #[test]
    fn the_test_target_never_points_at_the_real_service() {
        let t = || "fixture-token".to_string();
        assert_eq!(
            checked_target("51234", t(), Some(4800)),
            Some(TestTarget { port: 51234, token: t() })
        );
        assert_eq!(checked_target("4800", t(), Some(4800)), None);
        assert_eq!(checked_target("4747", t(), None), None);
        assert_eq!(checked_target("51234", " ".into(), None), None);
        assert_eq!(checked_target("0", t(), None), None);
        assert_eq!(checked_target("x", t(), None), None);
    }
}
