//! The eye that stays (T-347 S7, plan section 5): a small transparent window over every app and
//! Space, draggable, snapping to screen edges, remembering where it was put. A second window,
//! the popover, sits beside it for the peek, the mini panel and the speech bubbles. The geometry
//! here is plain arithmetic so it runs under `cargo test`; the window calls are thin.
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

pub const EYE: &str = "eye";
pub const POPOVER: &str = "eyepop";

/// Gap between the eye (or the popover) and the screen edge.
const MARGIN: f64 = 12.0;
/// Closer than this to an edge after a drag, and the eye sticks to it.
const SNAP: f64 = 48.0;
/// Space between the eye and the popover or the card beside it.
const GAP: f64 = 8.0;

/// A rectangle in logical points: x, y, width, height.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// The eye window's side, in points, for the size setting. The eye fills most of it; the rest
/// leaves room for the count badge.
pub fn side(size: &str) -> f64 {
    match size {
        "small" => 48.0,
        "large" => 88.0,
        _ => 64.0,
    }
}

/// Where the eye starts in a screen corner, inside the work area (below the menu bar, beside
/// the Dock).
pub fn corner_position(corner: &str, side: f64, area: Rect) -> (f64, f64) {
    let left = area.x + MARGIN;
    let right = area.x + area.w - side - MARGIN;
    let top = area.y + MARGIN;
    let bottom = area.y + area.h - side - MARGIN;
    match corner {
        "top-left" => (left, top),
        "top-right" => (right, top),
        "bottom-left" => (left, bottom),
        _ => (right, bottom),
    }
}

/// After a drag: kept inside the work area, and pulled to an edge it was dropped near.
pub fn snap(at: (f64, f64), side: f64, area: Rect) -> (f64, f64) {
    let (min_x, max_x) = (area.x + MARGIN, area.x + area.w - side - MARGIN);
    let (min_y, max_y) = (area.y + MARGIN, area.y + area.h - side - MARGIN);
    let mut x = at.0.clamp(min_x, max_x.max(min_x));
    let mut y = at.1.clamp(min_y, max_y.max(min_y));
    if x - min_x < SNAP {
        x = min_x;
    } else if max_x - x < SNAP {
        x = max_x;
    }
    if y - min_y < SNAP {
        y = min_y;
    } else if max_y - y < SNAP {
        y = max_y;
    }
    (x, y)
}

/// Where a window of `size` goes beside the eye: on the side facing the middle of the screen,
/// top edges aligned, then kept inside the work area.
pub fn beside(eye: Rect, size: (f64, f64), area: Rect) -> (f64, f64) {
    let eye_mid_x = eye.x + eye.w / 2.0;
    let x = if eye_mid_x > area.x + area.w / 2.0 {
        eye.x - GAP - size.0
    } else {
        eye.x + eye.w + GAP
    };
    let eye_mid_y = eye.y + eye.h / 2.0;
    let y = if eye_mid_y > area.y + area.h / 2.0 {
        eye.y + eye.h - size.1
    } else {
        eye.y
    };
    let x = x.clamp(area.x + MARGIN, (area.x + area.w - size.0 - MARGIN).max(area.x + MARGIN));
    let y = y.clamp(area.y + MARGIN, (area.y + area.h - size.1 - MARGIN).max(area.y + MARGIN));
    (x, y)
}

/// The popover's size for each of its modes.
pub fn popover_size(mode: &str) -> (f64, f64) {
    match mode {
        "panel" => (360.0, 440.0),
        "bubble" => (300.0, 112.0),
        "talk" => (760.0, 300.0),
        _ => (300.0, 168.0),
    }
}

fn position_file(dir: &Path) -> PathBuf {
    dir.join("eye-position.json")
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

fn forget_position(dir: &Path) {
    let _ = std::fs::remove_file(position_file(dir));
}

/// What the eye knows between calls: the settings it acts on, a "hide for a while" deadline,
/// the payload waiting for a window that is still loading, and a counter that settles drags.
#[derive(Default)]
pub struct Presence {
    inner: Mutex<Inner>,
    moves: AtomicU64,
}

#[derive(Default)]
struct Inner {
    mode: String,
    size: String,
    corner: Option<String>,
    show_in_fullscreen: bool,
    hidden_until: Option<Instant>,
    /// The popover is the voice bar (T-355): the screen glows while it is up.
    talking: bool,
    /// The page asked to hide while idle (setting "hide while idle").
    idle_hidden: bool,
    pending: std::collections::HashMap<String, Value>,
}

fn lock(m: &Mutex<Inner>) -> std::sync::MutexGuard<'_, Inner> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Whether the hidden eye window is loaded. It is never shown (T-355: Ocean is hidden until
/// called), but its page holds the voice conversation, so only "off" leaves it out.
pub fn floating_mode(mode: &str) -> bool {
    mode != "off"
}

impl Presence {
    fn wanted(&self) -> bool {
        let inner = lock(&self.inner);
        floating_mode(&inner.mode)
            && !inner.idle_hidden
            && inner.hidden_until.is_none_or(|until| Instant::now() >= until)
    }

    /// A payload for a window that may not have loaded yet: it is sent now and kept until the
    /// page asks for it.
    pub fn put(&self, label: &str, value: Value) {
        lock(&self.inner).pending.insert(label.to_string(), value);
    }

    pub fn take(&self, label: &str) -> Option<Value> {
        lock(&self.inner).pending.remove(label)
    }
}

fn data_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok()
}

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

/// A window's frame in logical points.
pub fn frame(window: &WebviewWindow) -> Option<Rect> {
    let scale = window.scale_factor().ok()?;
    let at = window.outer_position().ok()?.to_logical::<f64>(scale);
    let size = window.outer_size().ok()?.to_logical::<f64>(scale);
    Some(Rect { x: at.x, y: at.y, w: size.width, h: size.height })
}

fn build_eye(app: &AppHandle, side: f64) -> Option<WebviewWindow> {
    if let Some(window) = app.get_webview_window(EYE) {
        return Some(window);
    }
    WebviewWindowBuilder::new(app, EYE, WebviewUrl::App("eye.html".into()))
        .title("Ocean eye")
        .inner_size(side, side)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .accept_first_mouse(true)
        .build()
        .map_err(|e| crate::log::line(&format!("window {EYE}: {e}")))
        .ok()
}

fn build_popover(app: &AppHandle) -> Option<WebviewWindow> {
    if let Some(window) = app.get_webview_window(POPOVER) {
        return Some(window);
    }
    let size = popover_size("peek");
    WebviewWindowBuilder::new(app, POPOVER, WebviewUrl::App("eyepop.html".into()))
        .title("Ocean")
        .inner_size(size.0, size.1)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .accept_first_mouse(true)
        .build()
        .map_err(|e| crate::log::line(&format!("window {POPOVER}: {e}")))
        .ok()
}

/// macOS: whether the window may also appear over full-screen apps. `visible_on_all_workspaces`
/// joins every Space; showing in a full-screen app's Space also needs the auxiliary flag, which
/// Tauri does not expose (plan 5.5), so it is set on the NSWindow directly.
#[cfg(target_os = "macos")]
pub(crate) fn set_fullscreen_aux(window: &WebviewWindow, on: bool) {
    use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior};
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Ok(ptr) = target.ns_window() else {
            return;
        };
        // SAFETY: Tauri hands back the live NSWindow of this window, and this runs on the main
        // thread, where AppKit objects may be touched.
        let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
        let mut behaviour = ns.collectionBehavior();
        behaviour |= NSWindowCollectionBehavior::CanJoinAllSpaces;
        behaviour.set(NSWindowCollectionBehavior::FullScreenAuxiliary, on);
        ns.setCollectionBehavior(behaviour);
    });
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn set_fullscreen_aux(_window: &WebviewWindow, _on: bool) {}

fn place_eye(app: &AppHandle, window: &WebviewWindow, side: f64, corner: &str) {
    let Some(area) = work_area(window) else {
        return;
    };
    let saved = data_dir(app).and_then(|dir| load_position(&dir));
    let at = match saved {
        Some(at) => snap(at, side, area),
        None => corner_position(corner, side, area),
    };
    let _ = window.set_position(LogicalPosition::new(at.0, at.1));
}

/// Follows the settings: shows, hides, resizes and places the eye. Called at launch, on every
/// settings change, and when a "hide for a while" ends.
pub fn apply(app: &AppHandle, values: &serde_json::Map<String, Value>) {
    let text = |id: &str, default: &str| {
        values.get(id).and_then(Value::as_str).unwrap_or(default).to_string()
    };
    let mode = text("presence.mode", "menubar");
    let size = text("presence.size", "medium");
    let corner = text("presence.corner", "bottom-right");
    let show_in_fullscreen =
        !values.get("presence.hideInFullscreen").and_then(Value::as_bool).unwrap_or(true);
    let presence = app.state::<Presence>();
    let (corner_changed, size_changed) = {
        let mut inner = lock(&presence.inner);
        let corner_changed = inner.corner.as_deref().is_some_and(|c| c != corner);
        let size_changed = !inner.size.is_empty() && inner.size != size;
        inner.mode = mode.clone();
        inner.size = size.clone();
        inner.corner = Some(corner.clone());
        inner.show_in_fullscreen = show_in_fullscreen;
        (corner_changed, size_changed)
    };
    // A new corner is an explicit "put it there": the dragged position is forgotten.
    if corner_changed {
        if let Some(dir) = data_dir(app) {
            forget_position(&dir);
        }
    }
    sync(app, corner_changed || size_changed);
}

/// Shows or hides the eye to match what is wanted now. `replace` puts it back in its place.
pub fn sync(app: &AppHandle, replace: bool) {
    let presence = app.state::<Presence>();
    let (size, corner, aux) = {
        let inner = lock(&presence.inner);
        (inner.size.clone(), inner.corner.clone().unwrap_or_default(), inner.show_in_fullscreen)
    };
    let wanted = presence.wanted();
    if !wanted {
        if let Some(window) = app.get_webview_window(EYE) {
            let _ = window.hide();
        }
        hide_popover(app);
        return;
    }
    let side = side(&size);
    let existed = app.get_webview_window(EYE).is_some();
    let Some(window) = build_eye(app, side) else {
        return;
    };
    let _ = window.set_size(LogicalSize::new(side, side));
    set_fullscreen_aux(&window, aux);
    if !existed || replace {
        place_eye(app, &window, side, &corner);
    }
    // Loaded, never shown: the bar and the glow are how Ocean appears.
    let _ = window.hide();
}

/// The page hides the eye while nothing is happening (setting), and shows it again on events.
pub fn set_idle_hidden(app: &AppHandle, hidden: bool) {
    let changed = {
        let presence = app.state::<Presence>();
        let mut inner = lock(&presence.inner);
        let changed = inner.idle_hidden != hidden;
        inner.idle_hidden = hidden;
        changed
    };
    if changed {
        sync(app, false);
    }
}

/// "Hide for 1 hour" from the eye's menu. Showing again is checked on a timer, so a sleep of the
/// Mac does not lose it.
pub fn hide_for(app: &AppHandle, duration: Duration) {
    {
        let presence = app.state::<Presence>();
        lock(&presence.inner).hidden_until = Some(Instant::now() + duration);
    }
    sync(app, false);
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(duration + Duration::from_secs(1));
        {
            let presence = app.state::<Presence>();
            let mut inner = lock(&presence.inner);
            if inner.hidden_until.is_some_and(|until| Instant::now() < until) {
                return;
            }
            inner.hidden_until = None;
        }
        sync(&app, false);
    });
}

/// The eye moved (a drag, or a set_position). Once it has been still for a moment it snaps to
/// an edge it was dropped near and the place is saved.
pub fn moved(app: &AppHandle) {
    if !talking(app) {
        hide_popover(app);
    }
    let presence = app.state::<Presence>();
    let ticket = presence.moves.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(350));
        if app.state::<Presence>().moves.load(Ordering::SeqCst) != ticket {
            return;
        }
        let Some(window) = app.get_webview_window(EYE) else {
            return;
        };
        let (Some(at), Some(area)) = (frame(&window), work_area(&window)) else {
            return;
        };
        let to = snap((at.x, at.y), at.w, area);
        if (to.0 - at.x).abs() > 0.5 || (to.1 - at.y).abs() > 0.5 {
            let _ = window.set_position(LogicalPosition::new(to.0, to.1));
        }
        if let Some(dir) = data_dir(&app) {
            save_position(&dir, to);
        }
    });
}

/// The eye's frame when it is on screen, for the windows that open beside it.
pub fn visible_eye(app: &AppHandle) -> Option<(WebviewWindow, Rect)> {
    let window = app.get_webview_window(EYE)?;
    if !window.is_visible().unwrap_or(false) {
        return None;
    }
    let rect = frame(&window)?;
    Some((window, rect))
}

/// Puts `window` (of `size`) beside the eye. False when there is no eye on screen.
pub fn place_beside_eye(app: &AppHandle, window: &WebviewWindow, size: (f64, f64)) -> bool {
    let Some((eye, rect)) = visible_eye(app) else {
        return false;
    };
    let Some(area) = work_area(&eye) else {
        return false;
    };
    let at = beside(rect, size, area);
    let _ = window.set_position(LogicalPosition::new(at.0, at.1));
    true
}

/// Whether the voice bar is up.
pub fn talking(app: &AppHandle) -> bool {
    lock(&app.state::<Presence>().inner).talking
}

/// The popover was hidden, whatever it was showing.
pub fn closed(app: &AppHandle) {
    lock(&app.state::<Presence>().inner).talking = false;
}

/// Opens the popover in `mode` (peek, panel, bubble or talk) with `payload`. Peek, panel and
/// bubble sit beside the eye. Talk is the voice bar at the bottom of the pointer's screen, and
/// it stays on that screen for as long as it is up. Only the panel takes the keyboard: the
/// others never steal focus from the app in front.
pub fn show_popover(app: &AppHandle, mode: &str, payload: Value) {
    let talk = mode == "talk";
    if !talk && visible_eye(app).is_none() {
        // A note that has nowhere to show still ends the voice bar it was replacing.
        if talking(app) {
            hide_popover(app);
        }
        return;
    }
    let Some(window) = build_popover(app) else {
        return;
    };
    let aux = lock(&app.state::<Presence>().inner).show_in_fullscreen;
    set_fullscreen_aux(&window, aux);
    let size = popover_size(mode);
    let _ = window.set_size(LogicalSize::new(size.0, size.1));
    let fresh = talk && !talking(app);
    lock(&app.state::<Presence>().inner).talking = talk;
    if fresh {
        crate::windows::place_summoned(app, &window, size, aux);
    } else if !talk {
        place_beside_eye(app, &window, size);
    }
    let message = serde_json::json!({ "mode": mode, "payload": payload, "fresh": fresh });
    app.state::<Presence>().put(POPOVER, message.clone());
    let _ = window.emit("eyepop", message);
    // Edge glow only: Ocean answers out loud and the voice bar stays out of sight.
    if !(talk && crate::windows::look(app) == "glow") {
        let _ = window.show();
    }
    if mode == "panel" {
        let _ = window.set_focus();
    }
    if !talk {
        crate::windows::settle_glow(app);
    }
}

/// Whether `point` lies inside `rect` (edges included).
pub fn inside(point: (f64, f64), rect: Rect) -> bool {
    point.0 >= rect.x && point.0 <= rect.x + rect.w && point.1 >= rect.y && point.1 <= rect.y + rect.h
}

/// Hover, watched from here: macOS sends pointer-move events only to the active app, and the
/// eye's app is almost never the active one. So the cursor is checked against the eye a few
/// times a second, and the page is told when it enters or leaves.
pub fn watch_hover(app: AppHandle) {
    std::thread::spawn(move || {
        let mut over = false;
        loop {
            std::thread::sleep(Duration::from_millis(150));
            let now = app.get_webview_window(EYE).is_some_and(|eye| {
                if !eye.is_visible().unwrap_or(false) {
                    return false;
                }
                let (Ok(at), Ok(size), Ok(cursor)) =
                    (eye.outer_position(), eye.outer_size(), app.cursor_position())
                else {
                    return false;
                };
                let rect = Rect {
                    x: f64::from(at.x),
                    y: f64::from(at.y),
                    w: f64::from(size.width),
                    h: f64::from(size.height),
                };
                inside((cursor.x, cursor.y), rect)
            });
            if now != over {
                over = now;
                if let Some(eye) = app.get_webview_window(EYE) {
                    let _ = eye.emit("eye-hover", over);
                }
            }
        }
    });
}

pub fn hide_popover(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(POPOVER) {
        let _ = window.hide();
    }
    closed(app);
    crate::windows::settle_glow(app);
}

#[cfg(test)]
mod tests {
    use super::*;

    const AREA: Rect = Rect { x: 0.0, y: 25.0, w: 1440.0, h: 850.0 };

    #[test]
    fn corners_sit_inside_the_work_area() {
        assert_eq!(corner_position("top-left", 64.0, AREA), (12.0, 37.0));
        assert_eq!(corner_position("bottom-right", 64.0, AREA), (1364.0, 799.0));
        assert_eq!(corner_position("nonsense", 64.0, AREA), (1364.0, 799.0));
    }

    #[test]
    fn a_drop_near_an_edge_sticks_to_it_and_one_in_the_middle_stays() {
        assert_eq!(snap((30.0, 400.0), 64.0, AREA), (12.0, 400.0));
        assert_eq!(snap((1340.0, 790.0), 64.0, AREA), (1364.0, 799.0));
        assert_eq!(snap((700.0, 400.0), 64.0, AREA), (700.0, 400.0));
    }

    #[test]
    fn a_drop_off_screen_comes_back_inside() {
        assert_eq!(snap((-500.0, -500.0), 64.0, AREA), (12.0, 37.0));
        assert_eq!(snap((5000.0, 5000.0), 64.0, AREA), (1364.0, 799.0));
    }

    #[test]
    fn the_popover_opens_toward_the_middle_of_the_screen() {
        let right_bottom = Rect { x: 1364.0, y: 799.0, w: 64.0, h: 64.0 };
        let (x, y) = beside(right_bottom, (300.0, 168.0), AREA);
        assert_eq!(x, 1364.0 - 8.0 - 300.0);
        assert_eq!(y, 799.0 + 64.0 - 168.0);
        let left_top = Rect { x: 12.0, y: 37.0, w: 64.0, h: 64.0 };
        assert_eq!(beside(left_top, (300.0, 168.0), AREA), (84.0, 37.0));
    }

    #[test]
    fn a_tall_popover_is_kept_on_screen() {
        let eye = Rect { x: 12.0, y: 40.0, w: 64.0, h: 64.0 };
        let (_, y) = beside(eye, (360.0, 2000.0), AREA);
        assert_eq!(y, 37.0);
    }

    #[test]
    fn the_cursor_is_inside_only_within_the_frame() {
        let eye = Rect { x: 100.0, y: 100.0, w: 64.0, h: 64.0 };
        assert!(inside((100.0, 100.0), eye));
        assert!(inside((164.0, 164.0), eye));
        assert!(!inside((99.0, 120.0), eye));
        assert!(!inside((120.0, 165.0), eye));
    }

    #[test]
    fn sizes_and_modes_have_defaults() {
        assert_eq!(side("small"), 48.0);
        assert_eq!(side("whatever"), 64.0);
        assert_eq!(popover_size("panel"), (360.0, 440.0));
        assert_eq!(popover_size("x"), popover_size("peek"));
        assert!(floating_mode("menubar") && floating_mode("bubbles") && !floating_mode("off"));
    }

    #[test]
    fn a_saved_position_round_trips_and_junk_is_ignored() {
        let dir = std::env::temp_dir().join(format!("ocean-eye-test-{}", std::process::id()));
        save_position(&dir, (100.5, 200.0));
        assert_eq!(load_position(&dir), Some((100.5, 200.0)));
        std::fs::write(position_file(&dir), "{\"x\":\"a\"}").unwrap();
        assert_eq!(load_position(&dir), None);
        forget_position(&dir);
        assert_eq!(load_position(&dir), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
