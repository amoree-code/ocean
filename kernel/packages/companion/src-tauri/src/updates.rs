//! The app updates itself from the GitHub release (T-354). It looks on launch and once a day, and
//! installs only when the owner picks the menu bar entry. A download is checked against the public
//! key in tauri.conf.json before it replaces the app; with no key there, updating is off.
use crate::{log, settings};
use serde_json::Value;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager, menu::MenuItem};
use tauri_plugin_updater::{Update, UpdaterExt};

const SETTING: &str = "general.checkUpdates";

/// The menu bar entry and the update it offers, once one is found.
pub struct Updates {
    item: MenuItem<tauri::Wry>,
    found: Mutex<Option<Update>>,
}

fn has_key(updater: Option<&Value>) -> bool {
    updater.and_then(|u| u.get("pubkey")).and_then(Value::as_str).is_some_and(|k| !k.is_empty())
}

pub fn available(app: &AppHandle) -> bool {
    has_key(app.config().plugins.0.get("updater"))
}

/// Looks for a newer release. Says so in the menu, and in a banner the first time.
async fn check(app: &AppHandle) {
    let state = app.state::<Updates>();
    let found = match app.updater() {
        Ok(updater) => updater.check().await,
        Err(e) => Err(e),
    };
    match found {
        Ok(Some(update)) => {
            let version = update.version.clone();
            let _ = state.item.set_text(format!("Update to {version} and restart"));
            let new = state.found.lock().unwrap().replace(update).is_none_or(|old| old.version != version);
            if new {
                use tauri_plugin_notification::NotificationExt;
                let _ = app
                    .notification()
                    .builder()
                    .title("Ocean update")
                    .body(format!("Version {version} is ready. Install it from the menu bar icon."))
                    .show();
            }
        }
        Ok(None) => {
            let _ = state.item.set_text("Ocean is up to date");
        }
        Err(e) => {
            log::line(&format!("update check: {e}"));
            let _ = state.item.set_text("Could not check for updates");
        }
    }
}

/// The menu entry: installs what was found, else looks again.
pub fn clicked(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<Updates>();
        let update = state.found.lock().unwrap().clone();
        let Some(update) = update else {
            check(&app).await;
            return;
        };
        let _ = state.item.set_enabled(false);
        let _ = state.item.set_text("Downloading the update…");
        match update.download_and_install(|_, _| {}, || {}).await {
            // The normal exit path: the voice packs must unload first.
            Ok(()) => app.request_restart(),
            Err(e) => {
                log::line(&format!("update install: {e}"));
                let _ = state.item.set_text("Update failed. Try again");
                let _ = state.item.set_enabled(true);
            }
        }
    });
}

/// Keeps the entry and starts the quiet check: shortly after launch, then once a day.
pub fn start(app: &AppHandle, item: MenuItem<tauri::Wry>) {
    app.manage(Updates { item, found: Mutex::new(None) });
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(30));
        loop {
            let values = app.state::<settings::Settings>().values();
            if values.get(SETTING).and_then(Value::as_bool) != Some(false) {
                tauri::async_runtime::block_on(check(&app));
            }
            std::thread::sleep(Duration::from_secs(24 * 60 * 60));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::has_key;
    use serde_json::json;

    #[test]
    fn updating_is_off_without_a_public_key() {
        assert!(!has_key(None));
        assert!(!has_key(Some(&json!({ "pubkey": "" }))));
        assert!(has_key(Some(&json!({ "pubkey": "abc" }))));
    }
}
