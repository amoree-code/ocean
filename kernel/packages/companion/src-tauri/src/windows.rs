//! The app's windows: the dashboard, the summon bar and the approval card (T-347 S6). The eye
//! and its popover live in `presence` (S7).
//! The bar and the card are made on first use and then only shown and hidden.
//! A summon (T-355) is two windows on the pointer's screen: a click-through glow over the whole
//! screen, and the bar near its bottom edge.
use crate::presence::{self, Rect};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Monitor, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

pub const DASHBOARD: &str = "main";
pub const SUMMON: &str = "summon";
pub const CARD: &str = "card";
pub const GLOW: &str = "glow";

pub const SUMMON_SIZE: (f64, f64) = (760.0, 440.0);
/// Gap between a summoned bar and the bottom of the work area (above the Dock).
const BAR_MARGIN: f64 = 24.0;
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

/// A small frameless window that floats over other apps and every Space. A `clear` one draws
/// its own shape on a see-through background.
fn floating(app: &AppHandle, label: &str, page: &str, size: (f64, f64), clear: bool) -> Option<WebviewWindow> {
    if let Some(window) = app.get_webview_window(label) {
        return Some(window);
    }
    let background = if clear { (0, 0, 0, 0) } else { (26, 27, 30, 255) };
    WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into()))
        .title("Ocean")
        .transparent(clear)
        .shadow(!clear)
        .inner_size(size.0, size.1)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .background_color(tauri::window::Color(background.0, background.1, background.2, background.3))
        .build()
        .map_err(|e| crate::log::line(&format!("window {label}: {e}")))
        .ok()
}

/// Which of `screens` holds `point`, all in logical points.
pub fn screen_at(point: (f64, f64), screens: &[Rect]) -> Option<usize> {
    screens.iter().position(|s| {
        point.0 >= s.x && point.0 < s.x + s.w && point.1 >= s.y && point.1 < s.y + s.h
    })
}

/// Where a bar of `size` sits in `area`: centred, just above the bottom.
pub fn bottom_centre(size: (f64, f64), area: Rect) -> (f64, f64) {
    let x = area.x + (area.w - size.0) / 2.0;
    let y = area.y + area.h - size.1 - BAR_MARGIN;
    (x, y.max(area.y))
}

fn rect(at: tauri::PhysicalPosition<i32>, size: tauri::PhysicalSize<u32>, scale: f64) -> Rect {
    let at = at.to_logical::<f64>(scale);
    let size = size.to_logical::<f64>(scale);
    Rect { x: at.x, y: at.y, w: size.width, h: size.height }
}

/// The screen the pointer is on, else the primary one. The cursor comes in the primary
/// screen's pixels and each screen in its own, so both are compared in points.
fn pointer_monitor(app: &AppHandle) -> Option<Monitor> {
    let primary = app.primary_monitor().ok().flatten();
    let scale = primary.as_ref().map_or(1.0, Monitor::scale_factor);
    let found = app.cursor_position().ok().and_then(|cursor| {
        let mut monitors = app.available_monitors().ok()?;
        let screens: Vec<Rect> = monitors
            .iter()
            .map(|m| rect(*m.position(), *m.size(), m.scale_factor()))
            .collect();
        let at = screen_at((cursor.x / scale, cursor.y / scale), &screens)?;
        Some(monitors.swap_remove(at))
    });
    found.or(primary)
}

/// Puts `window` at the bottom of the pointer's screen and lights that screen up. The glow is
/// shown first so the bar stays above it.
pub fn place_summoned(app: &AppHandle, window: &WebviewWindow, size: (f64, f64), fullscreen: bool) {
    let Some(monitor) = pointer_monitor(app) else {
        return;
    };
    let area = monitor.work_area();
    let at = bottom_centre(size, rect(area.position, area.size, monitor.scale_factor()));
    if look(app) != "bar" {
        show_glow(app, &monitor, fullscreen);
    }
    let _ = window.set_position(LogicalPosition::new(at.0, at.1));
    presence::set_fullscreen_aux(window, fullscreen);
}

/// How Ocean appears when called (setting `presence.look`): "both", "bar" or "glow".
pub fn look(app: &AppHandle) -> String {
    let values = app.state::<crate::settings::Settings>().values();
    look_of(values.get("presence.look").and_then(serde_json::Value::as_str))
}

pub fn look_of(value: Option<&str>) -> String {
    match value {
        Some(v @ ("bar" | "glow")) => v.to_string(),
        _ => "both".to_string(),
    }
}

fn glow_window(app: &AppHandle) -> Option<WebviewWindow> {
    if let Some(window) = app.get_webview_window(GLOW) {
        return Some(window);
    }
    let window = WebviewWindowBuilder::new(app, GLOW, WebviewUrl::App("glow.html".into()))
        .title("Ocean")
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .focusable(false)
        .build()
        .map_err(|e| crate::log::line(&format!("window {GLOW}: {e}")))
        .ok()?;
    // Clicks and scrolling go to whatever is underneath. Without that the glow would lock the
    // screen, so it is not used at all.
    if let Err(e) = window.set_ignore_cursor_events(true) {
        crate::log::line(&format!("window {GLOW}: {e}"));
        let _ = window.destroy();
        return None;
    }
    Some(window)
}

fn show_glow(app: &AppHandle, monitor: &Monitor, fullscreen: bool) {
    let Some(window) = glow_window(app) else {
        return;
    };
    let screen = rect(*monitor.position(), *monitor.size(), monitor.scale_factor());
    // Size first: macOS resizes from the bottom edge, which would push a placed window up.
    let _ = window.set_size(LogicalSize::new(screen.w, screen.h));
    let _ = window.set_position(LogicalPosition::new(screen.x, screen.y));
    presence::set_fullscreen_aux(&window, fullscreen);
    if !window.is_visible().unwrap_or(false) {
        let _ = window.show();
        let _ = window.emit("glow-show", ());
    }
}

/// The glow goes when neither the summon bar nor the voice bar is on screen.
pub fn settle_glow(app: &AppHandle) {
    let summon = app
        .get_webview_window(SUMMON)
        .is_some_and(|w| w.is_visible().unwrap_or(false));
    if summon || presence::talking(app) {
        return;
    }
    if let Some(window) = app.get_webview_window(GLOW) {
        let _ = window.hide();
    }
}

/// The summon bar: at the bottom of the screen the pointer is on, focused.
pub fn toggle_summon(app: &AppHandle) {
    let Some(window) = summon_window(app) else {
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
    let Some(window) = summon_window(app) else {
        return;
    };
    let value = serde_json::json!({ "text": text });
    app.state::<crate::presence::Presence>().put(SUMMON, value.clone());
    let _ = window.emit("summon-prefill", value);
    show_summon(app, &window);
}

fn summon_window(app: &AppHandle) -> Option<WebviewWindow> {
    floating(app, SUMMON, "summon.html", SUMMON_SIZE, true)
}

fn show_summon(app: &AppHandle, window: &WebviewWindow) {
    place_summoned(app, window, SUMMON_SIZE, true);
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
    if label == presence::POPOVER {
        presence::closed(app);
    }
    settle_glow(app);
}

/// The approval card: beside the eye when the eye is on screen, otherwise top-right under the
/// menu bar. `focus` is true for the keyboard shortcut; a card that appears on its own does not
/// take the keys. `item` opens the card on that queue item (the eye's mini panel).
pub fn show_card(app: &AppHandle, focus: bool, item: Option<String>) {
    let Some(window) = floating(app, CARD, "card.html", CARD_SIZE, false) else {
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

#[cfg(test)]
mod tests {
    use super::*;

    const MAIN: Rect = Rect { x: 0.0, y: 0.0, w: 1440.0, h: 900.0 };
    const RIGHT: Rect = Rect { x: 1440.0, y: -180.0, w: 1920.0, h: 1080.0 };

    #[test]
    fn the_pointer_picks_its_screen() {
        assert_eq!(screen_at((10.0, 10.0), &[MAIN, RIGHT]), Some(0));
        assert_eq!(screen_at((1440.0, 10.0), &[MAIN, RIGHT]), Some(1));
        assert_eq!(screen_at((2000.0, -100.0), &[MAIN, RIGHT]), Some(1));
        assert_eq!(screen_at((-5.0, 10.0), &[MAIN, RIGHT]), None);
    }

    #[test]
    fn a_summoned_bar_sits_centred_above_the_bottom() {
        assert_eq!(bottom_centre((760.0, 440.0), MAIN), (340.0, 436.0));
        assert_eq!(bottom_centre((760.0, 440.0), RIGHT), (2020.0, 436.0));
        let short = Rect { x: 0.0, y: 25.0, w: 800.0, h: 400.0 };
        assert_eq!(bottom_centre((760.0, 440.0), short), (20.0, 25.0));
    }

    #[test]
    fn look_defaults_to_both() {
        assert_eq!(look_of(None), "both");
        assert_eq!(look_of(Some("bar")), "bar");
        assert_eq!(look_of(Some("glow")), "glow");
        assert_eq!(look_of(Some("floating")), "both");
    }
}
