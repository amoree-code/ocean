//! Ocean Companion: the desktop shell for the shared Home UI (T-347, S3).
//! Rust is the hub: it holds the API token, the port, one event stream and the state. The
//! dashboard webview is thin and never sees the token.
mod discovery;
mod hub;
mod keychain;
mod log;
mod sse;
mod store;
mod tray;
mod watchdog;
mod windows;

use hub::{ApiResult, Hub, HubState};
use serde_json::Value;
use std::sync::Arc;
use tauri::{AppHandle, Manager, RunEvent, State, WindowEvent};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

#[tauri::command]
async fn api(
    hub: State<'_, Arc<Hub>>,
    path: String,
    method: String,
    body: Option<Value>,
) -> Result<ApiResult, String> {
    let hub = hub.inner().clone();
    // The call blocks on the network, so it must not run on the thread that draws the window.
    tauri::async_runtime::spawn_blocking(move || hub.request(&path, &method, body))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn hub_state(hub: State<'_, Arc<Hub>>) -> HubState {
    hub.snapshot()
}

#[tauri::command]
fn store_load(app: AppHandle) -> Option<Value> {
    store::load(&app.path().app_data_dir().ok()?)
}

#[tauri::command]
fn store_save(app: AppHandle, data: Value) -> Result<(), String> {
    store::save(&app.path().app_data_dir().map_err(|e| e.to_string())?, &data)
}

#[tauri::command]
fn mounted(state: State<'_, watchdog::Mounted>) {
    state.set();
    log::line("dashboard mounted");
}

#[tauri::command]
fn log_line(line: String) {
    log::line(&format!("webview: {}", log::clean(&line, 300)));
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Default dashboard shortcut. S5 makes it remappable.
    let dashboard = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyO);
    let hub = Arc::new(Hub::new());

    let app = tauri::Builder::default()
        // Must be first: a second launch brings the running app forward instead of starting another.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            windows::show_dashboard(app);
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if shortcut == &dashboard && event.state() == ShortcutState::Pressed {
                        windows::toggle_dashboard(app);
                    }
                })
                .build(),
        )
        .manage(hub.clone())
        .manage(watchdog::Mounted::default())
        .invoke_handler(tauri::generate_handler![
            api, hub_state, store_load, store_save, mounted, log_line
        ])
        // Closing the window hides it: the app lives in the menu bar. Quit is in the tray menu.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .setup(move |app| {
            if let Ok(dir) = app.path().app_log_dir() {
                log::init(dir);
            }
            log::line("start");
            tray::build(app)?;
            let registered = app.global_shortcut().register(dashboard);
            if let Err(error) = &registered {
                log::line(&format!("shortcut Control+Option+O: not registered ({error})"));
            }
            let handle = app.handle().clone();
            hub.update(&handle, |s| s.shortcut = registered.is_ok());
            hub::spawn_relay(handle.clone(), hub.clone());
            watchdog::start(handle);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the Ocean Companion");

    app.run(|app, event| {
        // A click on the Dock icon while the window is hidden brings it back.
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { .. } = event {
            windows::show_dashboard(app);
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app, event);
    });
}
