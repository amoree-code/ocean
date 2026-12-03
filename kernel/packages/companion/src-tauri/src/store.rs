//! The Home layout and theme, kept in the app data folder as `home.json`. Written atomically; a
//! file that does not parse is moved aside to `home.json.bak` and defaults load.
use serde_json::Value;
use std::path::Path;

const MAX_BYTES: usize = 1_000_000;
const FILE: &str = "home.json";

pub fn load(dir: &Path) -> Option<Value> {
    let path = dir.join(FILE);
    let text = std::fs::read_to_string(&path).ok()?;
    match serde_json::from_str(&text) {
        Ok(value) => Some(value),
        Err(_) => {
            let _ = std::fs::rename(&path, dir.join("home.json.bak"));
            None
        }
    }
}

pub fn save(dir: &Path, data: &Value) -> Result<(), String> {
    let text = data.to_string();
    if text.len() > MAX_BYTES {
        return Err("settings too large".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = dir.join("home.json.tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, dir.join(FILE)).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::{load, save};
    use serde_json::json;
    use std::path::PathBuf;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("companion-store-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn saves_and_loads() {
        let dir = scratch("roundtrip");
        save(&dir, &json!({"theme": "paper"})).unwrap();
        assert_eq!(load(&dir), Some(json!({"theme": "paper"})));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_corrupt_file_is_moved_aside() {
        let dir = scratch("corrupt");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("home.json"), "{nope").unwrap();
        assert_eq!(load(&dir), None);
        assert!(dir.join("home.json.bak").exists());
        assert!(!dir.join("home.json").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_missing_file_is_none_and_oversize_is_refused() {
        let dir = scratch("missing");
        assert_eq!(load(&dir), None);
        let big = json!({"x": "a".repeat(1_100_000)});
        assert!(save(&dir, &big).is_err());
    }
}
