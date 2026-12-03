//! The app's windows: the dashboard, the summon bar and the approval card (T-347 S6). The eye
//! and its popover live in `presence` (S7).
//! The bar and the card are made on first use and then only shown and hidden.
use tauri::{AppHandle, Emitter, LogicalPosition, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const DASHBOARD: &str = "main";
pub const SUMMON: &str = "summon";
pub const CARD: &str = "card";

const SUMMON_SIZE: (f64, f64) = (640.0, 300.0);
const CARD_SIZE: (f64, f64) = (380.0, 260.0);
/// Gap between the card and the screen edge (and the menu bar).
const CARD_MARGIN: f64 = 16.0;

pub fn show_dashboard(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(DASHBOARD) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Visible and in front: hide it. Otherwise bring it forward.
pub fn toggle_dashboard(app: &AppHandle) {
    let Some(window) = app.get_webview_window(DASHBOARD) else {
        return;
    };
    let in_front = window.is_visible().unwrap_or(false)
        && window.is_focused().unwrap_or(false)
        && !window.is_minimized().unwrap_or(false);
    if in_front {
        let _ = window.hide();
    } else {
        show_dashboard(app);
    }
}

/// A small frameless window that floats over other apps and every Space.
fn floating(app: &AppHandle, label: &str, page: &str, size: (f64, f64)) -> Option<WebviewWindow> {
    if let Some(window) = app.get_webview_window(label) {
        return Some(window);
    }
    WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into()))
        .title("Ocean")
        .inner_size(size.0, size.1)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .background_color(tauri::window::Color(13, 13, 13, 255))
        .build()
        .map_err(|e| crate::log::line(&format!("window {label}: {e}")))
        .ok()
}

/// The summon bar: centred in the top third of the screen the pointer is on, focused.
pub fn toggle_summon(app: &AppHandle) {
    let Some(window) = floating(app, SUMMON, "summon.html", SUMMON_SIZE) else {
        return;
    };
    if window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false) {
        hide(app, SUMMON);
        return;
    }
    show_summon(app, &window);
}

/// The summon bar with `text` already typed (from the eye's mini panel). Nothing is sent: the
/// bar still shows the profile and waits for Run.
pub fn summon_with(app: &AppHandle, text: String) {
    let Some(window) = floating(app, SUMMON, "summon.html", SUMMON_SIZE) else {
        return;
    };
    let value = serde_json::json!({ "text": text });
    app.state::<crate::presence::Presence>().put(SUMMON, value.clone());
    let _ = window.emit("summon-prefill", value);
    show_summon(app, &window);
}

fn show_summon(app: &AppHandle, window: &WebviewWindow) {
    if let Ok(Some(monitor)) = window.current_monitor() {
        let scale = monitor.scale_factor();
        let at = monitor.position().to_logical::<f64>(scale);
        let size = monitor.size().to_logical::<f64>(scale);
        let x = at.x + (size.width - SUMMON_SIZE.0) / 2.0;
        let y = at.y + size.height / 4.0;
        let _ = window.set_position(LogicalPosition::new(x, y));
    }
    let _ = window.show();
    let _ = window.set_focus();
    // The eye listens while the bar is open.
    let _ = app.emit("summon-visible", true);
}

pub fn hide(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.hide();
    }
    if label == SUMMON {
        let _ = app.emit("summon-visible", false);
    }
}

/// The approval card: beside the eye when the eye is on screen, otherwise top-right under the
/// menu bar. `focus` is true for the keyboard shortcut; a card that appears on its own does not
/// take the keys. `item` opens the card on that queue item (the eye's mini panel).
pub fn show_card(app: &AppHandle, focus: bool, item: Option<String>) {
    let Some(window) = floating(app, CARD, "card.html", CARD_SIZE) else {
        return;
    };
    crate::presence::hide_popover(app);
    let beside_eye = crate::presence::place_beside_eye(app, &window, CARD_SIZE);
    if let (false, Ok(Some(monitor))) = (beside_eye, app.primary_monitor()) {
        let scale = monitor.scale_factor();
        let at = monitor.position().to_logical::<f64>(scale);
        let size = monitor.size().to_logical::<f64>(scale);
        let x = at.x + size.width - CARD_SIZE.0 - CARD_MARGIN;
        let y = at.y + CARD_MARGIN + 24.0;
        let _ = window.set_position(LogicalPosition::new(x, y));
    }
    let _ = window.show();
    // The page reads the queue again; it may have been hidden for a while.
    let _ = window.emit("card-refresh", serde_json::json!({ "item": item }));
    if focus {
        let _ = window.set_focus();
    }
}
