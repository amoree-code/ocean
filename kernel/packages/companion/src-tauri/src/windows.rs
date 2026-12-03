//! Showing, hiding and toggling the dashboard window.
use tauri::{AppHandle, Manager};

pub const DASHBOARD: &str = "main";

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
