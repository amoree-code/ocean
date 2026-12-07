//! The menu bar icon: a status line that follows the hub, Open and Quit. The count of items
//! waiting for the owner shows next to the icon.
use crate::hub::{Connection, HubState};
use crate::{updates, windows};
use tauri::{
    AppHandle, Emitter, Manager,
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
};

const TRAY_ID: &str = "main";

struct StatusItem(MenuItem<tauri::Wry>);

pub fn status_text(state: &HubState) -> String {
    match state.connection {
        Connection::Live => match state.needs_you {
            Some(0) | None => "Ocean: live".to_string(),
            Some(n) => format!("Ocean: live, {n} waiting for you"),
        },
        Connection::Connecting => "Ocean: connecting".to_string(),
        Connection::Offline => format!("Ocean: service not reachable on port {}", state.port),
        Connection::NoToken => "Ocean: no API token in the keychain".to_string(),
    }
}

fn title(state: &HubState) -> Option<String> {
    match (state.connection, state.needs_you) {
        (Connection::Live, Some(n)) if n > 0 => Some(n.to_string()),
        (Connection::Offline | Connection::NoToken, _) => Some("!".to_string()),
        _ => None,
    }
}

pub fn build(app: &tauri::App) -> tauri::Result<()> {
    let status = MenuItem::with_id(app, "status", "Ocean: connecting", false, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Open dashboard", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Settings…", true, Some("CmdOrCtrl+,"))?;
    let quit = MenuItem::with_id(app, "quit", "Quit Ocean", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[&status, &open, &settings, &PredefinedMenuItem::separator(app)?, &quit],
    )?;
    let update = MenuItem::with_id(app, "update", "Check for updates", true, None::<&str>)?;
    if updates::available(app.handle()) {
        menu.insert(&update, 3)?;
    }
    TrayIconBuilder::with_id(TRAY_ID)
        .icon_templated(Image::from_bytes(include_bytes!("../assets/tray.png"))?)
        .menu(&menu)
        .tooltip("Ocean")
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => windows::show_dashboard(app),
            "settings" => {
                windows::show_dashboard(app);
                let _ = app.emit("open-settings", ());
            }
            "update" => updates::clicked(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    app.manage(StatusItem(status));
    if updates::available(app.handle()) {
        updates::start(app.handle(), update);
    }
    Ok(())
}

pub fn apply(app: &AppHandle, state: &HubState) {
    let text = status_text(state);
    if let Some(item) = app.try_state::<StatusItem>() {
        let _ = item.0.set_text(&text);
    }
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(&text));
        let _ = tray.set_title(title(state));
    }
}

#[cfg(test)]
mod tests {
    use super::{status_text, title};
    use crate::hub::{Connection, HubState};

    fn state(connection: Connection, needs_you: Option<usize>) -> HubState {
        HubState { connection, port: 4747, needs_you, shortcut: true, paused: None, running: None }
    }

    #[test]
    fn status_follows_the_connection() {
        assert_eq!(status_text(&state(Connection::Live, Some(0))), "Ocean: live");
        assert_eq!(
            status_text(&state(Connection::Live, Some(2))),
            "Ocean: live, 2 waiting for you"
        );
        assert!(status_text(&state(Connection::Offline, None)).contains("4747"));
        assert!(status_text(&state(Connection::NoToken, None)).contains("keychain"));
    }

    #[test]
    fn the_title_shows_a_count_or_a_warning_only_when_there_is_something_to_say() {
        assert_eq!(title(&state(Connection::Live, Some(3))), Some("3".into()));
        assert_eq!(title(&state(Connection::Live, Some(0))), None);
        assert_eq!(title(&state(Connection::Offline, None)), Some("!".into()));
        assert_eq!(title(&state(Connection::Connecting, None)), None);
    }
}
