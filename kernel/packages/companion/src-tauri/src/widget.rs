//! The desktop widget (T-350, plan phase 7): a small panel that sits on the desktop, behind
//! every app window and on every Space, showing what needs the owner, what runs and what is
//! next. Separate from the eye, which floats on top. The geometry is plain arithmetic so it runs
//! under `cargo test`; the window calls are thin. macOS only: other systems get no widget.
use crate::presence::Rect;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

pub const WIDGET: &str = "widget";

/// Gap between the widget and the screen edge (and the menu bar).
const MARGIN: f64 = 16.0;

static MOVES: AtomicU64 = AtomicU64::new(0);

/// The window's width and height in points for the size setting. The page fills it.
pub fn dimensions(size: &str) -> (f64, f64) {
    match size {
        "small" => (170.0, 150.0),
        "large" => (300.0, 270.0),
        _ => (260.0, 190.0),
    }
}

/// The start place: top-right of the work area, where desktop widgets usually go.
pub fn default_position(size: (f64, f64), area: Rect) -> (f64, f64) {
    clamp_into((area.x + area.w - size.0 - MARGIN, area.y + MARGIN), size, area)
}

/// Kept fully inside the work area, so a smaller screen or a bigger size never hides it.
pub fn clamp_into(at: (f64, f64), size: (f64, f64), area: Rect) -> (f64, f64) {
    let max_x = (area.x + area.w - size.0 - MARGIN).max(area.x + MARGIN);
    let max_y = (area.y + area.h - size.1 - MARGIN).max(area.y + MARGIN);
    (at.0.clamp(area.x + MARGIN, max_x), at.1.clamp(area.y + MARGIN, max_y))
}

fn position_file(dir: &Path) -> PathBuf {
    dir.join("widget-position.json")
}

pub fn load_position(dir: &Path) -> Option<(f64, f64)> {
    let data: Value = serde_json::from_str(&std::fs::read_to_string(position_file(dir)).ok()?).ok()?;
    let (x, y) = (data["x"].as_f64()?, data["y"].as_f64()?);
    (x.is_finite() && y.is_finite()).then_some((x, y))
}

fn save_position(dir: &Path, at: (f64, f64)) {
    let _ = std::fs::create_dir_all(dir);
    let _ = std::fs::write(position_file(dir), serde_json::json!({ "x": at.0, "y": at.1 }).to_string());
}

fn data_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok()
}

fn build(app: &AppHandle, size: (f64, f64)) -> Option<WebviewWindow> {
    if let Some(window) = app.get_webview_window(WIDGET) {
        return Some(window);
    }
    WebviewWindowBuilder::new(app, WIDGET, WebviewUrl::App("widget.html".into()))
        .title("Ocean widget")
        .inner_size(size.0, size.1)
        .resizable(false)
        .decorations(false)
        .shadow(false)
        .always_on_top(false)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .accept_first_mouse(true)
        .background_color(tauri::window::Color(26, 27, 30, 255))
        .build()
        .map_err(|e| crate::log::line(&format!("window {WIDGET}: {e}")))
        .ok()
}

/// macOS: puts the window on the desktop. Its level is just above the desktop icons and below
/// every app window, so it never covers work but still takes a drag and a double-click (a window
/// under the icons gets no mouse events). It joins every Space, stays put when Mission Control
/// opens and is left out of Cmd-Tab.
#[cfg(target_os = "macos")]
fn pin_to_desktop(window: &WebviewWindow) {
    use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior};
    // kCGDesktopIconWindowLevel, plus one.
    const ABOVE_ICONS: isize = -2_147_483_603 + 1;
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Ok(ptr) = target.ns_window() else {
            return;
        };
        // SAFETY: Tauri hands back the live NSWindow of this window, and this runs on the main
        // thread, where AppKit objects may be touched.
        let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
        ns.setLevel(ABOVE_ICONS);
        let mut behaviour = ns.collectionBehavior();
        behaviour |= NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::IgnoresCycle;
        ns.setCollectionBehavior(behaviour);
    });
}

#[cfg(not(target_os = "macos"))]
fn pin_to_desktop(_window: &WebviewWindow) {}

fn work_area(window: &WebviewWindow) -> Option<Rect> {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())?;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let at = area.position.to_logical::<f64>(scale);
    let size = area.size.to_logical::<f64>(scale);
    Some(Rect { x: at.x, y: at.y, w: size.width, h: size.height })
}

/// Follows the settings: shows, hides, resizes and places the widget. Called at launch and on
/// every settings change.
pub fn apply(app: &AppHandle, values: &serde_json::Map<String, Value>) {
    if !cfg!(target_os = "macos") {
        return;
    }
    let enabled = values.get("widget.enabled").and_then(Value::as_bool).unwrap_or(false);
    if !enabled {
        if let Some(window) = app.get_webview_window(WIDGET) {
            let _ = window.hide();
        }
        return;
    }
    let size = dimensions(values.get("widget.size").and_then(Value::as_str).unwrap_or("medium"));
    let existed = app.get_webview_window(WIDGET).is_some();
    let Some(window) = build(app, size) else {
        return;
    };
    let _ = window.set_size(LogicalSize::new(size.0, size.1));
    pin_to_desktop(&window);
    if let Some(area) = work_area(&window) {
        let saved = data_dir(app).and_then(|dir| load_position(&dir));
        let at = match saved {
            Some(at) => clamp_into(at, size, area),
            None => default_position(size, area),
        };
        let _ = window.set_position(LogicalPosition::new(at.0, at.1));
    }
    let _ = (existed, window.show());
}

/// The widget moved (a drag). Once it has been still for a moment it is kept inside the screen
/// and the place is saved.
pub fn moved(app: &AppHandle) {
    let ticket = MOVES.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(350));
        if MOVES.load(Ordering::SeqCst) != ticket {
            return;
        }
        let Some(window) = app.get_webview_window(WIDGET) else {
            return;
        };
        let (Some(frame), Some(area)) = (crate::presence::frame(&window), work_area(&window)) else {
            return;
        };
        let to = clamp_into((frame.x, frame.y), (frame.w, frame.h), area);
        if (to.0 - frame.x).abs() > 0.5 || (to.1 - frame.y).abs() > 0.5 {
            let _ = window.set_position(LogicalPosition::new(to.0, to.1));
        }
        if let Some(dir) = data_dir(&app) {
            save_position(&dir, to);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const AREA: Rect = Rect { x: 0.0, y: 25.0, w: 1440.0, h: 800.0 };

    #[test]
    fn sizes_grow_and_unknown_is_medium() {
        assert!(dimensions("small").1 < dimensions("medium").1);
        assert!(dimensions("medium").1 < dimensions("large").1);
        assert_eq!(dimensions("huge"), dimensions("medium"));
    }

    #[test]
    fn starts_top_right_under_the_menu_bar() {
        let size = dimensions("medium");
        let at = default_position(size, AREA);
        assert_eq!(at, (1440.0 - size.0 - MARGIN, 25.0 + MARGIN));
    }

    #[test]
    fn stays_inside_the_screen() {
        let size = dimensions("large");
        assert_eq!(clamp_into((-500.0, -500.0), size, AREA), (MARGIN, 25.0 + MARGIN));
        let far = clamp_into((9000.0, 9000.0), size, AREA);
        assert_eq!(far, (1440.0 - size.0 - MARGIN, 25.0 + 800.0 - size.1 - MARGIN));
        // A screen smaller than the widget still gives a place on it.
        let tiny = Rect { x: 0.0, y: 0.0, w: 100.0, h: 100.0 };
        assert_eq!(clamp_into((50.0, 50.0), size, tiny), (MARGIN, MARGIN));
    }

    #[test]
    fn a_saved_place_round_trips_and_garbage_is_ignored() {
        let dir = std::env::temp_dir().join(format!("ocean-widget-test-{}", std::process::id()));
        save_position(&dir, (12.5, 30.0));
        assert_eq!(load_position(&dir), Some((12.5, 30.0)));
        std::fs::write(position_file(&dir), "not json").unwrap();
        assert_eq!(load_position(&dir), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
