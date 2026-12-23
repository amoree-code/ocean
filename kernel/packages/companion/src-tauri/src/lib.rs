//! Ocean Companion: the desktop shell for the shared Home UI (T-347, S3).
//! Rust is the hub: it holds the API token, the port, one event stream and the state. The
//! dashboard webview is thin and never sees the token.
mod autostart;
mod discovery;
mod fonts;
mod hub;
mod keychain;
mod log;
mod meetings;
mod presence;
mod settings;
mod shortcuts;
mod speech;
mod speech_remote;
mod respell;
mod voice;
mod wake;
mod sse;
mod store;
mod tray;
mod updates;
mod vad;
mod watchdog;
mod widget;
mod windows;

use hub::{ApiResult, Hub, HubState};
use serde_json::Value;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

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

#[derive(serde::Serialize)]
struct TalkResult {
    #[serde(flatten)]
    reply: ApiResult,
    /// The sentences already said aloud, joined by spaces.
    spoken: String,
}

/// One spoken turn, streamed (T-347 S7v D part 2): each sentence is said as it arrives and shown
/// in the talk box (`talk-say`, with the eye's `id` for the turn); the reply comes back with what
/// was said, so the eye says only the rest.
#[tauri::command]
async fn talk(app: AppHandle, hub: State<'_, Arc<Hub>>, body: Value, id: u64) -> Result<TalkResult, String> {
    let hub = hub.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let values = app.state::<settings::Settings>().values();
        let mut turn = None;
        let mut spoken = String::new();
        let reply = hub.talk(body, |sentence| {
            let t = *turn.get_or_insert_with(|| speech::stream_begin(&app, &values));
            speech::stream_push(&app, t, sentence);
            if !spoken.is_empty() {
                spoken.push(' ');
            }
            spoken.push_str(sentence);
            let _ = app.emit("talk-say", serde_json::json!({ "id": id, "text": spoken }));
        });
        if let Some(t) = turn {
            speech::stream_end(&app, t);
        }
        TalkResult { reply, spoken }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn connection_probe(hub: State<'_, Arc<Hub>>) -> Result<hub::Probe, String> {
    let hub = hub.inner().clone();
    tauri::async_runtime::spawn_blocking(move || hub.probe())
        .await
        .map_err(|e| e.to_string())
}

/// Installed font families (the web view cannot list them itself).
#[tauri::command]
async fn fonts_list() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(fonts::list).await.map_err(|e| e.to_string())
}

/// Whether the login item is really on disk, for screens that show the state read back.
#[tauri::command]
fn autostart_state() -> bool {
    #[cfg(target_os = "macos")]
    {
        autostart::agents_dir().is_some_and(|dir| autostart::is_enabled(&dir))
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

#[tauri::command]
fn hub_state(hub: State<'_, Arc<Hub>>) -> HubState {
    hub.snapshot()
}

/// The last queue items and running runs the hub read (`HubLists`), for a window just opened.
#[tauri::command]
fn hub_lists(hub: State<'_, Arc<Hub>>) -> hub::HubLists {
    hub.lists()
}

#[tauri::command]
fn store_load(app: AppHandle) -> Option<Value> {
    store::load(&app.path().app_data_dir().ok()?)
}

#[tauri::command]
fn store_save(app: AppHandle, data: Value) -> Result<(), String> {
    store::save(&app.path().app_data_dir().map_err(|e| e.to_string())?, &data)
}

fn data_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

/// Settings that Rust itself must act on. The web registry owns everything else.
fn apply_settings(app: &AppHandle, values: &serde_json::Map<String, Value>) {
    wake::sync(app, values);
    // The AI switch (T-348 S2): the hub stops sending model calls while it is off.
    app.state::<Arc<Hub>>().set_ai_enabled(hub::ai_enabled(values));
    #[cfg(target_os = "macos")]
    {
        let dock = values.get("general.dockIcon").and_then(Value::as_bool).unwrap_or(true);
        let _ = app.set_dock_visibility(dock);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, values);
    // Start on login: the LaunchAgent file follows the setting (default off).
    #[cfg(target_os = "macos")]
    {
        let on = values.get("general.startOnLogin").and_then(Value::as_bool).unwrap_or(false);
        if let (Some(dir), Ok(exe)) = (autostart::agents_dir(), std::env::current_exe()) {
            // A test build leaves the installed app's login item alone.
            if !(on && autostart::is_build_output(&exe)) {
                if let Err(error) = autostart::set(&dir, &exe, on) {
                    log::line(&format!("start on login: {error}"));
                }
            }
        }
    }
    // Text and interface size: the web view's own zoom, 80 to 150 percent.
    let percent = values.get("appearance.textSize").and_then(Value::as_f64).unwrap_or(100.0);
    if let Some(window) = app.get_webview_window(windows::DASHBOARD) {
        let _ = window.set_zoom(percent.clamp(80.0, 150.0) / 100.0);
    }
    presence::apply(app, values);
    widget::apply(app, values);
}

/// The system's global-shortcut registry, as the shortcuts module sees it.
struct System<'a>(&'a AppHandle);
impl shortcuts::Registrar for System<'_> {
    fn register(&self, s: Shortcut) -> Result<(), String> {
        self.0.global_shortcut().register(s).map_err(|e| e.to_string())
    }
    fn unregister(&self, s: Shortcut) -> Result<(), String> {
        self.0.global_shortcut().unregister(s).map_err(|e| e.to_string())
    }
}

/// Registers the global shortcuts `values` ask for and tells the hub whether the dashboard one is
/// live. Returns the ids the system refused, with why.
fn sync_shortcuts(
    app: &AppHandle,
    values: &serde_json::Map<String, Value>,
) -> std::collections::BTreeMap<String, String> {
    let bindings = app.state::<shortcuts::Bindings>();
    let failed = bindings.sync(&System(app), values);
    for (id, error) in &failed {
        log::line(&format!("shortcut {id}: not registered ({error})"));
    }
    let live = bindings.is_active(shortcuts::DASHBOARD_ID);
    app.state::<Arc<Hub>>().update(app, |s| s.shortcut = live);
    let _ = app.emit("shortcuts-state", bindings.snapshot());
    failed
}

fn broadcast_settings(app: &AppHandle, store: &settings::Settings) {
    apply_settings(app, &store.values());
    let _ = app.emit("settings-changed", store.snapshot());
}

#[tauri::command]
fn settings_get(store: State<'_, settings::Settings>) -> Value {
    store.snapshot()
}

#[tauri::command]
fn settings_set(
    app: AppHandle,
    store: State<'_, settings::Settings>,
    id: String,
    value: Option<Value>,
) -> Result<(), String> {
    // A global shortcut is only saved once the system accepts its keys.
    if id.starts_with("shortcuts.") {
        let mut next = store.values();
        match &value {
            Some(v) => next.insert(id.clone(), v.clone()),
            None => next.remove(&id),
        };
        if let Some(error) = sync_shortcuts(&app, &next).remove(&id) {
            return Err(format!("shortcut taken: {error}"));
        }
    }
    store.set(&data_dir(&app)?, &id, value)?;
    broadcast_settings(&app, &store);
    Ok(())
}

/// Import and reset-all. Returns how many incoming keys were dropped as invalid.
#[tauri::command]
fn settings_replace(
    app: AppHandle,
    store: State<'_, settings::Settings>,
    values: serde_json::Map<String, Value>,
) -> Result<usize, String> {
    let dropped = store.replace(&data_dir(&app)?, values)?;
    // Refused keys keep their old binding and show in the panel; the import itself stands.
    sync_shortcuts(&app, &store.values());
    broadcast_settings(&app, &store);
    Ok(dropped)
}

/// Which global bindings are live and which the system refused.
#[tauri::command]
fn shortcuts_state(bindings: State<'_, shortcuts::Bindings>) -> Value {
    bindings.snapshot()
}

/// The Settings recorder: releases every global shortcut while it listens, so the keys reach it.
#[tauri::command]
fn shortcuts_recording(app: AppHandle, on: bool) {
    app.state::<shortcuts::Bindings>().set_paused(&System(&app), on);
    let live = app.state::<shortcuts::Bindings>().is_active(shortcuts::DASHBOARD_ID);
    app.state::<Arc<Hub>>().update(&app, |s| s.shortcut = live || on);
}

#[tauri::command]
fn settings_dismiss_notice(store: State<'_, settings::Settings>) {
    store.clear_notice();
}

/// Writes the export file and shows it in Finder. Returns the path.
#[tauri::command]
fn settings_export(app: AppHandle, store: State<'_, settings::Settings>) -> Result<String, String> {
    let path = settings::export(&data_dir(&app)?, &store.values())?;
    reveal(&path);
    Ok(path.display().to_string())
}

#[tauri::command]
fn snippets_list(app: AppHandle) -> Result<Vec<String>, String> {
    Ok(settings::snippets_list(&data_dir(&app)?))
}

#[tauri::command]
fn snippet_read(app: AppHandle, name: String) -> Result<String, String> {
    settings::snippet_read(&data_dir(&app)?, &name)
}

/// Creates the snippets folder if needed and shows it in Finder.
#[tauri::command]
fn snippets_open(app: AppHandle) -> Result<String, String> {
    let dir = settings::snippets_dir(&data_dir(&app)?);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    open_with_default(dir.as_os_str());
    Ok(dir.display().to_string())
}

/// Opens a web page in the default browser: a sign-in link from Connections. Only https.
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") || url.chars().any(char::is_whitespace) {
        return Err("only https links open".into());
    }
    open_command(url.as_ref()).spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// The command that opens a file, folder or link in its default app.
fn open_command(target: &std::ffi::OsStr) -> std::process::Command {
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(target_os = "windows")]
    let mut command = std::process::Command::new("explorer");
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut command = std::process::Command::new("xdg-open");
    command.arg(target);
    command
}

fn open_with_default(target: &std::ffi::OsStr) {
    let _ = open_command(target).spawn();
}

/// Shows a file in the file manager: selected in Finder, else its folder opens.
fn reveal(path: &std::path::Path) {
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open").arg("-R").arg(path).spawn();
    #[cfg(not(target_os = "macos"))]
    open_with_default(path.parent().unwrap_or(path).as_os_str());
}

// Window commands are async: a sync command runs on the main thread, and building a window there
// from a command never finished (the card did not appear; seen on macOS, S6).

/// The summon bar, the approval card and the eye's popover hide themselves (Esc, a click
/// elsewhere, Close).
#[tauri::command]
async fn window_hide(app: AppHandle, label: String) {
    if label == windows::SUMMON || label == windows::CARD || label == presence::POPOVER {
        windows::hide(&app, &label);
    }
}

#[tauri::command]
async fn card_show(app: AppHandle, focus: bool, item: Option<String>) {
    windows::show_card(&app, focus, item);
}

#[tauri::command]
async fn dashboard_show(app: AppHandle) {
    windows::show_dashboard(&app);
}

#[tauri::command]
async fn dashboard_toggle(app: AppHandle) {
    windows::toggle_dashboard(&app);
}

/// The eye's popover: `peek` (hover), `panel` (click) or `bubble` (an event worth saying).
#[tauri::command]
async fn eye_popover(app: AppHandle, mode: String, payload: Option<Value>) {
    if matches!(mode.as_str(), "peek" | "panel" | "bubble" | "talk") {
        presence::show_popover(&app, &mode, payload.unwrap_or(Value::Null));
    }
}

/// The page hides the eye while idle ("hide while idle") and shows it again on events.
#[tauri::command]
async fn eye_idle_hidden(app: AppHandle, hidden: bool) {
    presence::set_idle_hidden(&app, hidden);
}

/// What a window was sent while it was still loading (the popover's mode, the bar's text).
#[tauri::command]
fn window_payload(presence: State<'_, presence::Presence>, label: String) -> Option<Value> {
    presence.take(&label)
}

/// The summon bar, opened from the eye's panel with the question already typed.
#[tauri::command]
async fn summon_open(app: AppHandle, text: String) {
    windows::summon_with(&app, log::clean(&text, 8000));
}

/// The eye's right-click menu. Built each time so Pause reads the current state.
#[tauri::command]
async fn eye_menu(app: AppHandle) -> Result<(), String> {
    use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
    let Some(window) = app.get_webview_window(presence::EYE) else {
        return Ok(());
    };
    let hub = app.state::<Arc<Hub>>().inner().clone();
    let paused = hub.snapshot().paused == Some(true);
    // The AI that answers (T-348 S3): the providers that can answer now, read from the service.
    // Without a listing, or with only one choice, the menu simply has no such entry.
    let providers = tauri::async_runtime::spawn_blocking(move || {
        let listing = hub.request("/talk/providers", "GET", None);
        if listing.ok { hub::menu_providers(&listing.json) } else { Vec::new() }
    })
    .await
    .map_err(|e| e.to_string())?;
    let item = |id: &str, text: &str| MenuItem::with_id(&app, id, text, true, None::<&str>);
    let e = |e: tauri::Error| e.to_string();
    let menu = Menu::new(&app).map_err(e)?;
    menu.append(&item("eye-open", "Open dashboard").map_err(e)?).map_err(e)?;
    menu.append(&item("eye-hide", "Hide for 1 hour").map_err(e)?).map_err(e)?;
    let pause = if paused { item("eye-resume", "Resume Ocean") } else { item("eye-pause", "Pause Ocean") };
    menu.append(&pause.map_err(e)?).map_err(e)?;
    if providers.len() > 1 {
        let checks = providers
            .iter()
            .map(|(id, name, selected)| {
                CheckMenuItem::with_id(&app, format!("eye-ai-{id}"), name, true, *selected, None::<&str>)
            })
            .collect::<Result<Vec<_>, _>>()
            .map_err(e)?;
        let refs: Vec<&dyn IsMenuItem<tauri::Wry>> =
            checks.iter().map(|c| c as &dyn IsMenuItem<tauri::Wry>).collect();
        menu.append(&Submenu::with_items(&app, "AI that answers", true, &refs).map_err(e)?).map_err(e)?;
    }
    menu.append(&PredefinedMenuItem::separator(&app).map_err(e)?).map_err(e)?;
    menu.append(&item("eye-settings", "Settings…").map_err(e)?).map_err(e)?;
    menu.append(&item("eye-quit", "Quit Ocean").map_err(e)?).map_err(e)?;
    window.popup_menu(&menu).map_err(e)
}

fn eye_menu_event(app: &AppHandle, id: &str) {
    match id {
        "eye-open" => windows::show_dashboard(app),
        "eye-hide" => presence::hide_for(app, std::time::Duration::from_secs(60 * 60)),
        "eye-pause" | "eye-resume" => {
            let app = app.clone();
            let pause = id == "eye-pause";
            std::thread::spawn(move || {
                let ok = app.state::<Arc<Hub>>().set_paused(&app, pause);
                log::line(&format!("eye menu: {} {}", if pause { "pause" } else { "resume" }, if ok { "ok" } else { "failed" }));
            });
        }
        "eye-settings" => {
            windows::show_dashboard(app);
            let _ = app.emit("open-settings", ());
        }
        "eye-quit" => app.exit(0),
        // A provider picked in the AI submenu: only a known id goes to the service.
        other if other.starts_with("eye-ai-") => {
            let Some(provider) = other.strip_prefix("eye-ai-").filter(|p| hub::known_provider(p)) else {
                return;
            };
            let app = app.clone();
            let provider = provider.to_string();
            std::thread::spawn(move || {
                let body = serde_json::json!({ "provider": provider });
                let reply = app.state::<Arc<Hub>>().request("/talk/provider", "POST", Some(body));
                log::line(&format!("eye menu: AI {} {}", provider, if reply.ok { "ok" } else { "failed" }));
            });
        }
        _ => {}
    }
}

/// The fallback banner. It carries no buttons: it only says to open Ocean (the click round-trip
/// of notification actions is not verified, plan section 6).
#[tauri::command]
fn notify_banner(app: AppHandle, title: String, body: String) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    app.notification()
        .builder()
        .title(log::clean(&title, 80))
        .body(log::clean(&body, 200))
        .show()
        .map_err(|e| e.to_string())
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

// ---------- voice (S7v) ----------

fn voice_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(voice::packs_dir(&data_dir(app)?))
}

fn listening_on(app: &AppHandle) -> bool {
    app.state::<settings::Settings>().values().get("voice.listen").and_then(Value::as_bool) == Some(true)
}

/// The talk keys: down starts the microphone, up turns the speech into text and opens it in the
/// summon bar. Nothing is sent from here; the bar waits for the user.
fn push_to_talk(app: &AppHandle, down: bool) {
    if !listening_on(app) {
        if down {
            let _ = app.emit("voice-state", serde_json::json!({ "phase": "error", "message": "Listening is off. Turn it on in Settings > Voice." }));
        }
        return;
    }
    let voice = app.state::<voice::Voice>();
    log::line(if down { "talk keys: down" } else { "talk keys: up" });
    if down {
        // The eye stops talking when you start.
        speech::silence(app);
        match voice.start(app) {
            // The voice bar comes up as soon as the keys are down, as it does for the name.
            Ok(()) if talk_direct(&app.state::<settings::Settings>().values()) => {
                let _ = app.emit("voice-wake", ());
            }
            Ok(()) => {}
            Err(e) => log::line(&format!("voice: {e}")),
        }
        return;
    }
    let Ok(dir) = voice_dir(app) else { return };
    let values = app.state::<settings::Settings>().values();
    voice::finish(app, dir, values, |app, t| deliver_transcript(app, t.text, t.language));
}

/// What was said goes straight to Ocean (the eye sends it and says the answer), or, when the
/// owner wants to check it first, opens in the summon bar.
pub(crate) fn deliver_transcript(app: &AppHandle, text: String, language: String) {
    let values = app.state::<settings::Settings>().values();
    if talk_direct(&values) {
        // A spoken request starts (or continues) the voice session: no keys for the next one.
        let session = wake::session_wanted(&values);
        if session {
            wake::session_heard(app);
        }
        let _ = app.emit("voice-heard", serde_json::json!({ "text": text, "language": language, "session": session }));
    } else {
        windows::summon_with(app, text);
    }
}

/// Whether the name alone opens a voice session (else it arms the next sentence only).
pub(crate) fn session_on_wake(app: &AppHandle) -> bool {
    let values = app.state::<settings::Settings>().values();
    talk_direct(&values) && wake::session_wanted(&values)
}

/// Speech goes straight to a spoken answer, unless the owner asked to check it first or the eye
/// (which holds the conversation) is off.
fn talk_direct(values: &serde_json::Map<String, Value>) -> bool {
    values.get("voice.reply").and_then(Value::as_str).unwrap_or("talk") == "talk"
        && values.get("presence.mode").and_then(Value::as_str) != Some("off")
}

fn speech_fallback(lang: Option<&str>) -> speech::Lang {
    if lang == Some("ar") { speech::Lang::Arabic } else { speech::Lang::English }
}

/// Says a bubble aloud when "The eye speaks" is on; otherwise does nothing.
#[tauri::command]
fn speak(app: AppHandle, text: String, lang: Option<String>) {
    let values = app.state::<settings::Settings>().values();
    if values.get("voice.speak").and_then(Value::as_bool) != Some(true) {
        return;
    }
    speech::speak(&app, &text, &values, speech_fallback(lang.as_deref()));
}

/// Speaks even while "The eye speaks" is off: the settings test button and Ocean's answers in a
/// conversation the owner started.
#[tauri::command]
fn speak_now(app: AppHandle, text: String, lang: Option<String>) {
    let values = app.state::<settings::Settings>().values();
    speech::speak(&app, &text, &values, speech_fallback(lang.as_deref()));
}

/// Says a line after what is being said, in the same turn (the rest of a streamed answer).
#[tauri::command]
fn speak_more(app: AppHandle, text: String, lang: Option<String>) {
    let values = app.state::<settings::Settings>().values();
    speech::speak_more(&app, &text, &values, speech_fallback(lang.as_deref()));
}

/// The eye steers the voice session: "free" (answered, listen again), "hold" (an approved
/// action runs), "end" (a goodbye) or "close" (✕ on the answer).
#[tauri::command]
fn voice_session(app: AppHandle, op: String) -> Result<(), String> {
    match op.as_str() {
        "free" => wake::session_free(&app),
        "hold" => wake::session_hold(&app),
        "end" => wake::session_end(&app, "words"),
        "close" => wake::session_end(&app, "closed"),
        other => return Err(format!("unknown session op {other}")),
    }
    Ok(())
}

#[tauri::command]
fn voice_session_state(session: State<'_, wake::Session>) -> bool {
    session.active()
}

#[tauri::command]
fn speech_stop(app: AppHandle) {
    speech::silence(&app);
}

#[tauri::command]
fn speech_voices() -> Result<Vec<speech::SystemVoice>, String> {
    speech::voices()
}

#[tauri::command]
fn voice_packs(app: AppHandle, voice: State<'_, voice::Voice>) -> Result<Value, String> {
    Ok(serde_json::to_value(voice.list(&voice_dir(&app)?)).unwrap_or(Value::Null))
}

#[tauri::command]
fn voice_pack_download(app: AppHandle, id: String) -> Result<(), String> {
    voice::download(&app, voice_dir(&app)?, &id)
}

#[tauri::command]
fn voice_pack_cancel(voice: State<'_, voice::Voice>, id: String) {
    voice.cancel(&id);
}

#[tauri::command]
fn voice_pack_delete(app: AppHandle, voice: State<'_, voice::Voice>, id: String) -> Result<(), String> {
    voice.delete(&voice_dir(&app)?, &id)?;
    let _ = app.emit("voice-packs", ());
    Ok(())
}

/// Settings > Voice test: `true` starts listening, `false` stops and sends the text back as a
/// `voice-test` event instead of opening the summon bar.
#[tauri::command]
fn voice_test(app: AppHandle, voice: State<'_, voice::Voice>, on: bool) -> Result<(), String> {
    if on {
        return voice.start(&app);
    }
    let values = app.state::<settings::Settings>().values();
    voice::finish(&app, voice_dir(&app)?, values, |app, t| {
        let _ = app.emit("voice-test", serde_json::to_value(&t).unwrap_or(Value::Null));
    });
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let hub = Arc::new(Hub::new());

    let app = tauri::Builder::default()
        // Must be first: a second launch brings the running app forward instead of starting another.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            windows::show_dashboard(app);
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    let action = app.state::<shortcuts::Bindings>().action_for(shortcut);
                    if action == Some(shortcuts::Action::PushToTalk) {
                        push_to_talk(app, event.state() == ShortcutState::Pressed);
                        return;
                    }
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    match action {
                        Some(shortcuts::Action::ToggleDashboard) => windows::toggle_dashboard(app),
                        Some(shortcuts::Action::Summon) => windows::toggle_summon(app),
                        Some(shortcuts::Action::NextApproval) => windows::show_card(app, true, None),
                        Some(shortcuts::Action::PushToTalk) | None => {}
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(hub.clone())
        .manage(watchdog::Mounted::default())
        .manage(shortcuts::Bindings::default())
        .manage(presence::Presence::default())
        .manage(voice::Voice::default())
        .manage(speech::Speaker::default())
        .manage(wake::Wake::default())
        .manage(wake::Session::default())
        .on_menu_event(|app, event| eye_menu_event(app, event.id.as_ref()))
        .invoke_handler(tauri::generate_handler![
            api,
            open_url,
            hub_state,
            meetings::meeting_status,
            meetings::meeting_record,
            meetings::meeting_stop,
            hub_lists,
            connection_probe,
            fonts_list,
            autostart_state,
            store_load,
            store_save,
            mounted,
            log_line,
            settings_get,
            settings_set,
            settings_replace,
            settings_dismiss_notice,
            settings_export,
            snippets_list,
            snippet_read,
            snippets_open,
            shortcuts_state,
            shortcuts_recording,
            window_hide,
            card_show,
            dashboard_show,
            dashboard_toggle,
            eye_popover,
            eye_idle_hidden,
            eye_menu,
            window_payload,
            summon_open,
            notify_banner,
            voice_packs,
            voice_pack_download,
            voice_pack_cancel,
            voice_pack_delete,
            voice_test,
            speak,
            speak_now,
            speak_more,
            talk,
            voice_session,
            voice_session_state,
            speech_stop,
            speech_voices
        ])
        // Closing the window hides it: the app lives in the menu bar. Quit is in the tray menu.
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = window.hide();
            }
            // A drag of the eye: snap and save once it is still.
            WindowEvent::Moved(_) if window.label() == presence::EYE => {
                presence::moved(window.app_handle());
            }
            WindowEvent::Moved(_) if window.label() == widget::WIDGET => {
                widget::moved(window.app_handle());
            }
            _ => {}
        })
        .setup(move |app| {
            if let Ok(dir) = app.path().app_log_dir() {
                log::init(dir);
            }
            log::line("start");
            if let Some(target) = discovery::test_target() {
                log::line(&format!("test target: fixture on port {}", target.port));
            } else if discovery::test_target_refused() {
                log::line("test target refused: it is the real service's port, or incomplete");
            }
            let store = settings::Settings::open(&app.path().app_data_dir()?);
            let values = store.values();
            app.manage(store);
            apply_settings(app.handle(), &values);
            // Default: the dashboard opens at launch. A setting can keep it in the menu bar.
            if values.get("general.openAtLaunch").and_then(Value::as_bool) == Some(false) {
                if let Some(window) = app.get_webview_window(windows::DASHBOARD) {
                    let _ = window.hide();
                }
            }
            tray::build(app)?;
            let handle = app.handle().clone();
            sync_shortcuts(&handle, &values);
            hub::spawn_relay(handle.clone(), hub.clone());
            presence::watch_hover(handle.clone());
            watchdog::start(handle);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the Ocean Companion");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            app.state::<wake::Wake>().stop();
            app.state::<speech::Speaker>().stop();
            app.state::<voice::Voice>().unload();
        }
        // A click on the Dock icon while the window is hidden brings it back.
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { .. } = event {
            windows::show_dashboard(app);
        }
    });
}
