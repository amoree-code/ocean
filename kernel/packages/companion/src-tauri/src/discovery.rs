//! Where the local Ocean API listens. The service writes `{ port, pid, startedAt }` to
//! `bridge/state/api.json` under the workspace root; the file is read again on every connect
//! because the service may have restarted on another port.
use serde_json::Value;
use std::path::PathBuf;

pub const DEFAULT_PORT: u16 = 4747;

/// The workspace root: `OCEAN_ROOT` when set, otherwise `~/ocean`.
pub fn ocean_root() -> PathBuf {
    if let Some(root) = std::env::var_os("OCEAN_ROOT").filter(|v| !v.is_empty()) {
        return PathBuf::from(root);
    }
    PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join("ocean")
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

pub fn port() -> u16 {
    std::fs::read_to_string(ocean_root().join("bridge/state/api.json"))
        .ok()
        .and_then(|text| parse_port(&text))
        .unwrap_or(DEFAULT_PORT)
}

#[cfg(test)]
mod tests {
    use super::{DEFAULT_PORT, parse_port};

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
}
