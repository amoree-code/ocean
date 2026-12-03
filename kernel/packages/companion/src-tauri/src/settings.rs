//! App settings: one flat map of `id -> value` in `settings.json` (app data folder), plus the
//! `snippets/` folder of user CSS. Only values that differ from the default are stored; the
//! web registry owns the ids, defaults and validation, this module owns the file.
//!
//! The file is versioned (`schema`), written atomically, and a file that does not parse is moved
//! aside to `settings.json.bak` with a notice. It never holds a secret.
use serde_json::{Map, Value, json};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

pub const SCHEMA: u64 = 1;
const FILE: &str = "settings.json";
const MAX_TOTAL: usize = 500_000;
const MAX_VALUE: usize = 100_000;
const MAX_CSS: u64 = 200_000;

#[derive(Default)]
pub struct Settings {
    values: Mutex<Map<String, Value>>,
    notice: Mutex<Option<String>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// `area.name`, lower-case start, letters, digits, `_` and `-` after the dot. Cannot escape
/// anything because it is only ever a map key.
pub fn valid_id(id: &str) -> bool {
    let mut parts = id.split('.');
    let first = parts.next().unwrap_or("");
    let rest: Vec<&str> = parts.collect();
    id.len() <= 80
        && !first.is_empty()
        && first.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        && first.starts_with(|c: char| c.is_ascii_lowercase())
        && !rest.is_empty()
        && rest.iter().all(|p| {
            !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        })
}

fn valid_value(value: &Value) -> bool {
    value.to_string().len() <= MAX_VALUE
}

/// Reads the file. Returns the values and, when something went wrong, a notice for the user.
pub fn load(dir: &Path) -> (Map<String, Value>, Option<String>) {
    let path = dir.join(FILE);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return (Map::new(), None);
    };
    let parsed: Option<Value> = serde_json::from_str(&text).ok();
    let schema = parsed.as_ref().and_then(|v| v["schema"].as_u64());
    let values = parsed.as_ref().and_then(|v| v["values"].as_object().cloned());
    match (schema, values) {
        (Some(s), Some(values)) if s <= SCHEMA => {
            let clean: Map<String, Value> = values
                .into_iter()
                .filter(|(k, v)| valid_id(k) && valid_value(v))
                .collect();
            (clean, None)
        }
        (Some(s), _) if s > SCHEMA => {
            // Written by a newer app. Keep it untouched and run on defaults this session.
            let _ = std::fs::rename(&path, dir.join("settings.json.newer"));
            (
                Map::new(),
                Some("Settings were saved by a newer version. They were kept in settings.json.newer.".into()),
            )
        }
        _ => {
            let _ = std::fs::rename(&path, dir.join("settings.json.bak"));
            (
                Map::new(),
                Some("The settings file could not be read. It was moved to settings.json.bak and defaults are in use.".into()),
            )
        }
    }
}

fn save_file(dir: &Path, values: &Map<String, Value>) -> Result<(), String> {
    let text = serde_json::to_string_pretty(&json!({ "schema": SCHEMA, "values": values }))
        .map_err(|e| e.to_string())?;
    if text.len() > MAX_TOTAL {
        return Err("settings too large".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = dir.join("settings.json.tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, dir.join(FILE)).map_err(|e| e.to_string())
}

impl Settings {
    pub fn open(dir: &Path) -> Self {
        let (values, notice) = load(dir);
        Self { values: Mutex::new(values), notice: Mutex::new(notice) }
    }

    pub fn snapshot(&self) -> Value {
        json!({
            "schema": SCHEMA,
            "values": Value::Object(lock(&self.values).clone()),
            "notice": lock(&self.notice).clone(),
        })
    }

    pub fn values(&self) -> Map<String, Value> {
        lock(&self.values).clone()
    }

    pub fn clear_notice(&self) {
        *lock(&self.notice) = None;
    }

    /// `None` removes the key (back to the default).
    pub fn set(&self, dir: &Path, id: &str, value: Option<Value>) -> Result<(), String> {
        if !valid_id(id) {
            return Err("invalid setting id".into());
        }
        let mut values = lock(&self.values);
        let mut next = values.clone();
        match value {
            Some(v) if valid_value(&v) => {
                next.insert(id.to_string(), v);
            }
            Some(_) => return Err("value too large".into()),
            None => {
                next.remove(id);
            }
        }
        save_file(dir, &next)?;
        *values = next;
        Ok(())
    }

    /// Replaces everything (import, reset all). Invalid keys are dropped; returns how many.
    pub fn replace(&self, dir: &Path, incoming: Map<String, Value>) -> Result<usize, String> {
        let total = incoming.len();
        let next: Map<String, Value> = incoming
            .into_iter()
            .filter(|(k, v)| valid_id(k) && valid_value(v))
            .collect();
        let dropped = total - next.len();
        let mut values = lock(&self.values);
        save_file(dir, &next)?;
        *values = next;
        Ok(dropped)
    }
}

// ---- CSS snippets: `snippets/<name>.css` in the app data folder ----

pub fn snippets_dir(dir: &Path) -> PathBuf {
    dir.join("snippets")
}

/// A plain file name ending in `.css`: no separators, no leading dot.
pub fn valid_snippet(name: &str) -> bool {
    name.len() <= 100
        && name.ends_with(".css")
        && !name.starts_with('.')
        && !name.contains(['/', '\\', '\0'])
        && !name.chars().any(char::is_control)
}

pub fn snippets_list(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(snippets_dir(dir))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let is_file = entry.file_type().map(|t| t.is_file()).unwrap_or(false);
            (is_file && valid_snippet(&name)).then_some(name)
        })
        .collect();
    names.sort();
    names
}

pub fn snippet_read(dir: &Path, name: &str) -> Result<String, String> {
    if !valid_snippet(name) {
        return Err("invalid snippet name".into());
    }
    let path = snippets_dir(dir).join(name);
    let size = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
    if size > MAX_CSS {
        return Err("snippet too large".into());
    }
    std::fs::read_to_string(path).map_err(|e| e.to_string())
}

/// Writes the export file and returns its path.
pub fn export(dir: &Path, values: &Map<String, Value>) -> Result<PathBuf, String> {
    let folder = dir.join("exports");
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let path = folder.join("ocean-companion-settings.json");
    let text = serde_json::to_string_pretty(&json!({ "schema": SCHEMA, "values": values }))
        .map_err(|e| e.to_string())?;
    std::fs::write(&path, text).map_err(|e| e.to_string())?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("companion-settings-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn ids_are_dotted_names_only() {
        assert!(valid_id("appearance.theme"));
        assert!(valid_id("presence.eye-style"));
        assert!(valid_id("a1.b_c.d"));
        assert!(!valid_id("theme"));
        assert!(!valid_id("Appearance.theme"));
        assert!(!valid_id("a..b"));
        assert!(!valid_id("a.b c"));
        assert!(!valid_id("../x.y"));
        assert!(!valid_id(&format!("a.{}", "x".repeat(90))));
    }

    #[test]
    fn set_persists_and_none_resets() {
        let dir = scratch("set");
        let s = Settings::open(&dir);
        s.set(&dir, "appearance.theme", Some(json!("paper"))).unwrap();
        assert_eq!(Settings::open(&dir).values()["appearance.theme"], json!("paper"));
        s.set(&dir, "appearance.theme", None).unwrap();
        assert!(Settings::open(&dir).values().is_empty());
        assert!(s.set(&dir, "bad id", Some(json!(1))).is_err());
    }

    #[test]
    fn a_corrupt_file_is_moved_aside_with_a_notice() {
        let dir = scratch("corrupt");
        std::fs::write(dir.join(FILE), "{nope").unwrap();
        let s = Settings::open(&dir);
        assert!(s.values().is_empty());
        assert!(s.snapshot()["notice"].is_string());
        assert!(dir.join("settings.json.bak").exists());
        assert!(!dir.join(FILE).exists());
    }

    #[test]
    fn a_newer_schema_is_kept_not_overwritten() {
        let dir = scratch("newer");
        std::fs::write(dir.join(FILE), r#"{"schema":99,"values":{"a.b":1}}"#).unwrap();
        let s = Settings::open(&dir);
        assert!(s.values().is_empty());
        assert!(dir.join("settings.json.newer").exists());
    }

    #[test]
    fn unknown_keys_in_the_file_are_dropped_on_load() {
        let dir = scratch("dirty");
        std::fs::write(dir.join(FILE), r#"{"schema":1,"values":{"ok.one":1,"bad key":2}}"#).unwrap();
        let s = Settings::open(&dir);
        assert_eq!(s.values().len(), 1);
    }

    #[test]
    fn replace_drops_invalid_keys_and_counts_them() {
        let dir = scratch("replace");
        let s = Settings::open(&dir);
        let mut incoming = Map::new();
        incoming.insert("a.b".into(), json!(true));
        incoming.insert("nope".into(), json!(true));
        assert_eq!(s.replace(&dir, incoming).unwrap(), 1);
        assert_eq!(Settings::open(&dir).values().len(), 1);
    }

    #[test]
    fn snippet_names_cannot_leave_the_folder() {
        assert!(valid_snippet("mine.css"));
        assert!(!valid_snippet("../mine.css"));
        assert!(!valid_snippet("a/b.css"));
        assert!(!valid_snippet(".hidden.css"));
        assert!(!valid_snippet("mine.txt"));
    }

    #[test]
    fn snippets_list_and_read() {
        let dir = scratch("snip");
        std::fs::create_dir_all(snippets_dir(&dir)).unwrap();
        std::fs::write(snippets_dir(&dir).join("b.css"), "a{}").unwrap();
        std::fs::write(snippets_dir(&dir).join("a.css"), "b{}").unwrap();
        std::fs::write(snippets_dir(&dir).join("note.txt"), "x").unwrap();
        assert_eq!(snippets_list(&dir), vec!["a.css", "b.css"]);
        assert_eq!(snippet_read(&dir, "a.css").unwrap(), "b{}");
        assert!(snippet_read(&dir, "../settings.json").is_err());
    }
}
