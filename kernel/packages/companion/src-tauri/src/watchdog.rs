//! The mount watchdog. The dashboard page calls the `mounted` command as soon as the shared UI is
//! on screen. If that has not happened 3 s after launch (the black window seen once in the
//! spike), reload the page once and log it; if the second try also fails, log that too.
use crate::{log, windows};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Manager};

#[derive(Default)]
pub struct Mounted(AtomicBool);

impl Mounted {
    pub fn set(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    fn get(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        for attempt in 1..=2 {
            std::thread::sleep(Duration::from_secs(3));
            if app.state::<Mounted>().get() {
                return;
            }
            if attempt == 2 {
                log::line("watchdog: the dashboard did not mount after a reload");
                return;
            }
            log::line("watchdog: no mount after 3 s, reloading once");
            if let Some(window) = app.get_webview_window(windows::DASHBOARD) {
                let _ = window.eval("window.location.reload()");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::Mounted;

    #[test]
    fn starts_unmounted_and_stays_mounted() {
        let mounted = Mounted::default();
        assert!(!mounted.get());
        mounted.set();
        assert!(mounted.get());
    }
}
