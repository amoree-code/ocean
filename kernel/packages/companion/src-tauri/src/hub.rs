//! The hub: the one place that talks to the Ocean API. It owns the token, the port, one SSE
//! connection and the connection state. Windows never see the token and never open their own
//! connection: they call the `api` command and listen for `ocean-event` and `hub-state`.
use crate::{discovery, keychain, log, sse::SseParser, tray};
use serde::Serialize;
use serde_json::{Value, json};
use std::io::{BufRead, BufReader};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Connection {
    Connecting,
    Live,
    Offline,
    NoToken,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct HubState {
    pub connection: Connection,
    pub port: u16,
    /// Items waiting for the owner (`GET /queue`), once known.
    pub needs_you: Option<usize>,
    /// Whether the global dashboard shortcut registered.
    pub shortcut: bool,
    /// Ocean's kill switch (`GET /pause`), once known.
    pub paused: Option<bool>,
    /// Runs in progress (`GET /runs?state=running`), once known.
    pub running: Option<usize>,
}

/// The last queue items and running runs the hub read, for every window: the eye popover, the
/// approval card and the new-item alerts use these instead of reading the API again. `None`
/// until a read has worked.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct HubLists {
    /// `items` of `GET /queue`.
    pub queue: Option<Value>,
    /// `runs` of `GET /runs?state=running`.
    pub running: Option<Value>,
}

impl HubLists {
    /// Keep the `key` array of a good reply in `slot`. True when it changed.
    fn keep(slot: &mut Option<Value>, reply: &ApiResult, key: &str) -> bool {
        if !reply.ok {
            return false;
        }
        let Some(list) = reply.json.get(key).filter(|v| v.is_array()) else {
            return false;
        };
        if slot.as_ref() == Some(list) {
            return false;
        }
        *slot = Some(list.clone());
        true
    }
}

/// What the first-run Connection step shows. Never carries the token, only whether there is one.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    pub api_json: bool,
    pub port: u16,
    pub token: bool,
    pub reachable: bool,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct ApiResult {
    pub ok: bool,
    pub status: u16,
    pub json: Value,
}

impl ApiResult {
    fn failed(status: u16) -> Self {
        Self { ok: false, status, json: Value::Null }
    }

    /// What a call that needs the model gets while the owner has AI switched off (T-348 S2).
    /// 409 with `off: true`, so the pages tell it from a paused service (423) or a dead one (0).
    fn ai_off() -> Self {
        Self { ok: false, status: 409, json: serde_json::json!({ "off": true, "error": "AI is off" }) }
    }
}

pub struct Hub {
    token: Mutex<Option<String>>,
    state: Mutex<HubState>,
    lists: Mutex<HubLists>,
    call: ureq::Agent,
    /// `POST /ask` waits for the whole run; the service stops it at 15 minutes.
    ask: ureq::Agent,
    stream: ureq::Agent,
    /// The owner's AI switch (`ai.enabled`). While it is off no call that waits for a model is
    /// sent: `/ask`, `/talk` and the provider test. Everything else (queue, approvals) still works.
    ai_off: AtomicBool,
}

/// The providers the service can use for talk (T-348 S1). The eye's menu offers only these, so a
/// menu id can never name anything else.
const PROVIDERS: [(&str, &str); 4] =
    [("claude", "Claude"), ("codex", "Codex"), ("deepseek", "DeepSeek"), ("openrouter", "OpenRouter")];

pub fn known_provider(id: &str) -> bool {
    PROVIDERS.iter().any(|(known, _)| *known == id)
}

/// What the eye's menu lists from `GET /talk/providers`: the providers that can answer now, as
/// (id, name, in use).
pub fn menu_providers(listing: &Value) -> Vec<(String, String, bool)> {
    let Some(list) = listing.get("providers").and_then(Value::as_array) else {
        return Vec::new();
    };
    list.iter()
        .filter(|p| p["available"] == true)
        .filter_map(|p| {
            let id = p["id"].as_str()?;
            let (_, name) = PROVIDERS.iter().find(|(known, _)| *known == id)?;
            Some((id.to_string(), (*name).to_string(), p["selected"] == true))
        })
        .collect()
}

/// `ai.enabled` from the settings map; on unless the owner turned it off.
pub fn ai_enabled(values: &serde_json::Map<String, Value>) -> bool {
    values.get("ai.enabled").and_then(Value::as_bool).unwrap_or(true)
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Only a plain absolute path on the local API: no scheme, no host, no control characters.
pub fn valid_path(path: &str) -> bool {
    path.starts_with('/')
        && !path.starts_with("//")
        && path.len() <= 2048
        && !path.chars().any(|c| c.is_control() || c.is_whitespace() || c == '\\')
}

/// Calls that wait for a model (`/ask` runs an agent, `/talk` one spoken turn, `/talk/provider/test` a trial one): the long timeout.
fn is_ask(path: &str, method: &str) -> bool {
    let route = path.split('?').next().unwrap_or(path);
    method == "POST" && (route == "/ask" || route == "/talk" || route == "/talk/provider/test")
}

pub fn valid_method(method: &str) -> bool {
    matches!(method, "GET" | "POST" | "PUT" | "PATCH" | "DELETE")
}

impl Hub {
    pub fn new() -> Self {
        Self {
            token: Mutex::new(None),
            state: Mutex::new(HubState {
                connection: Connection::Connecting,
                port: discovery::DEFAULT_PORT,
                needs_you: None,
                shortcut: false,
                paused: None,
                running: None,
            }),
            lists: Mutex::new(HubLists::default()),
            // No kept-alive connections: the service closes an idle one after a few seconds, and
            // a POST sent on it failed as "not reachable" (ureq does not resend a POST). A fresh
            // local connection costs nothing.
            call: ureq::AgentBuilder::new()
                .timeout_connect(Duration::from_secs(3))
                .timeout(Duration::from_secs(15))
                .max_idle_connections(0)
                .build(),
            ask: ureq::AgentBuilder::new()
                .timeout_connect(Duration::from_secs(3))
                .timeout(Duration::from_secs(16 * 60))
                .max_idle_connections(0)
                .build(),
            // The server sends a keep-alive every 25 s; 70 s of silence means the link is dead.
            stream: ureq::AgentBuilder::new()
                .timeout_connect(Duration::from_secs(3))
                .timeout_read(Duration::from_secs(70))
                .build(),
            ai_off: AtomicBool::new(false),
        }
    }

    pub fn snapshot(&self) -> HubState {
        lock(&self.state).clone()
    }

    pub fn lists(&self) -> HubLists {
        lock(&self.lists).clone()
    }

    /// Keep a list from a reply; when it changed, send every window the lists.
    fn keep_list(&self, app: &AppHandle, reply: &ApiResult, queue: bool) {
        let next = {
            let mut lists = lock(&self.lists);
            let changed = if queue {
                HubLists::keep(&mut lists.queue, reply, "items")
            } else {
                HubLists::keep(&mut lists.running, reply, "runs")
            };
            if !changed {
                return;
            }
            lists.clone()
        };
        let _ = app.emit("hub-lists", &next);
    }

    /// Change the state; when it differs, tell every window and the tray.
    pub fn update(&self, app: &AppHandle, change: impl FnOnce(&mut HubState)) {
        let next = {
            let mut state = lock(&self.state);
            let before = state.clone();
            change(&mut state);
            if *state == before {
                return;
            }
            state.clone()
        };
        let _ = app.emit("hub-state", &next);
        tray::apply(app, &next);
    }

    fn token(&self) -> Option<String> {
        if let Some(target) = discovery::test_target() {
            return Some(target.token);
        }
        let mut cached = lock(&self.token);
        if cached.is_none() {
            *cached = keychain::read_token();
        }
        cached.clone()
    }

    /// Checks the three things a person can fix: the service wrote `api.json`, the keychain has
    /// a token, and something listens on the port. Re-reads the keychain so a Retry sees a token
    /// that was added a moment ago.
    pub fn probe(&self) -> Probe {
        self.forget_token();
        let port = discovery::port();
        let address = std::net::SocketAddr::from(([127, 0, 0, 1], port));
        Probe {
            api_json: discovery::test_target().is_some() || discovery::api_json_exists(),
            port,
            token: self.token().is_some(),
            reachable: std::net::TcpStream::connect_timeout(&address, Duration::from_secs(1)).is_ok(),
        }
    }

    fn forget_token(&self) {
        *lock(&self.token) = None;
    }

    /// One API call. A 401 re-reads the keychain once (the token may have been rotated).
    pub fn set_ai_enabled(&self, on: bool) {
        self.ai_off.store(!on, Ordering::Relaxed);
    }

    fn ai_blocked(&self) -> bool {
        self.ai_off.load(Ordering::Relaxed)
    }

    pub fn request(&self, path: &str, method: &str, body: Option<Value>) -> ApiResult {
        if !valid_path(path) || !valid_method(method) {
            return ApiResult::failed(400);
        }
        if is_ask(path, method) && self.ai_blocked() {
            return ApiResult::ai_off();
        }
        for attempt in 0..2 {
            let Some(token) = self.token() else {
                return ApiResult::failed(0);
            };
            let url = format!("http://127.0.0.1:{}{}", discovery::port(), path);
            let agent = if is_ask(path, method) { &self.ask } else { &self.call };
            match send(agent, &url, method, &token, body.as_ref()) {
                Ok((401, _)) if attempt == 0 => self.forget_token(),
                Ok((status, text)) => {
                    return ApiResult {
                        ok: (200..300).contains(&status),
                        status,
                        json: serde_json::from_str(&text).unwrap_or(Value::Null),
                    };
                }
                Err(()) => return ApiResult::failed(0),
            }
        }
        ApiResult::failed(0)
    }

    /// `POST /talk` as a stream (T-347 S7v D part 2): each sentence of the answer goes to
    /// `on_sentence` as the model writes it, and the reply comes back as `request` would give it.
    /// An older service that ignores `stream` answers plain JSON, which works the same.
    pub fn talk(&self, body: Value, mut on_sentence: impl FnMut(&str)) -> ApiResult {
        let mut body = body;
        if self.ai_blocked() {
            return ApiResult::ai_off();
        }
        let Some(fields) = body.as_object_mut() else {
            return ApiResult::failed(400);
        };
        fields.insert("stream".into(), Value::Bool(true));
        for attempt in 0..2 {
            let Some(token) = self.token() else {
                return ApiResult::failed(0);
            };
            let url = format!("http://127.0.0.1:{}/talk", discovery::port());
            let reply = self.ask.post(&url).set("Authorization", &format!("Bearer {token}")).send_json(body.clone());
            let response = match reply {
                Ok(response) => response,
                Err(ureq::Error::Status(401, _)) if attempt == 0 => {
                    self.forget_token();
                    continue;
                }
                Err(ureq::Error::Status(status, response)) => {
                    let text = response.into_string().unwrap_or_default();
                    return ApiResult { ok: false, status, json: serde_json::from_str(&text).unwrap_or(Value::Null) };
                }
                Err(e) => {
                    log::line(&format!("api POST /talk: {}", log::clean(&e.kind().to_string(), 120)));
                    return ApiResult::failed(0);
                }
            };
            if !response.content_type().contains("ndjson") {
                let status = response.status();
                let text = response.into_string().unwrap_or_default();
                return ApiResult {
                    ok: (200..300).contains(&status),
                    status,
                    json: serde_json::from_str(&text).unwrap_or(Value::Null),
                };
            }
            return read_talk(BufReader::new(response.into_reader()), &mut on_sentence);
        }
        ApiResult::failed(0)
    }

    fn refresh_queue(&self, app: &AppHandle) {
        let reply = self.request("/queue", "GET", None);
        if !reply.ok {
            return;
        }
        self.keep_list(app, &reply, true);
        let count = reply.json["items"].as_array().map(Vec::len);
        self.update(app, |state| state.needs_you = count);
    }

    /// What the eye shows besides the queue: the kill switch and the runs in progress.
    fn refresh_pause(&self, app: &AppHandle) {
        let reply = self.request("/pause", "GET", None);
        if reply.ok {
            let paused = reply.json["paused"].as_bool();
            self.update(app, |state| state.paused = paused);
        }
    }

    fn refresh_running(&self, app: &AppHandle) {
        let reply = self.request("/runs?state=running&limit=500", "GET", None);
        if reply.ok {
            self.keep_list(app, &reply, false);
            let count = reply.json["runs"].as_array().map(Vec::len);
            self.update(app, |state| state.running = count);
        }
    }

    /// Pause or resume Ocean (the eye's menu). The server announces it, and the state follows.
    pub fn set_paused(&self, app: &AppHandle, pause: bool) -> bool {
        let reply = if pause {
            self.request("/pause", "POST", Some(serde_json::json!({ "reason": "companion eye" })))
        } else {
            self.request("/resume", "POST", Some(serde_json::json!({})))
        };
        if reply.ok {
            self.update(app, |state| state.paused = Some(pause));
        }
        reply.ok
    }
}

fn send(
    agent: &ureq::Agent,
    url: &str,
    method: &str,
    token: &str,
    body: Option<&Value>,
) -> Result<(u16, String), ()> {
    let request = agent.request(method, url).set("Authorization", &format!("Bearer {token}"));
    let reply = match body {
        Some(body) if method != "GET" => request.send_json(body.clone()),
        _ => request.call(),
    };
    match reply {
        Ok(response) => Ok((response.status(), response.into_string().unwrap_or_default())),
        Err(ureq::Error::Status(code, response)) => {
            Ok((code, response.into_string().unwrap_or_default()))
        }
        Err(e) => {
            // The path only, never the body or the token.
            log::line(&format!("api {method} {}: {}", url.rsplit_once(':').map_or(url, |(_, p)| p), log::clean(&e.kind().to_string(), 120)));
            Err(())
        }
    }
}

/// One line of a streamed `/talk`.
#[derive(Debug, PartialEq)]
pub enum TalkLine {
    Sentence(String),
    /// The last line: the reply, or the error, in the shape `request` gives.
    Done(ApiResult),
}

pub fn talk_line(line: &str) -> Option<TalkLine> {
    let v: Value = serde_json::from_str(line.trim()).ok()?;
    match v.get("type")?.as_str()? {
        "sentence" => Some(TalkLine::Sentence(v.get("text")?.as_str()?.to_string())),
        "reply" => Some(TalkLine::Done(ApiResult {
            ok: true,
            status: 200,
            json: json!({ "say": v["say"], "action": v["action"], "risky": v["risky"] }),
        })),
        "error" => Some(TalkLine::Done(ApiResult {
            ok: false,
            status: 502,
            json: json!({ "error": v["error"], "reason": v["reason"] }),
        })),
        _ => None,
    }
}

/// Reads a streamed `/talk` to its reply; a stream that ends without one is "No answer".
pub fn read_talk(reader: impl BufRead, on_sentence: &mut impl FnMut(&str)) -> ApiResult {
    for line in reader.lines() {
        let Ok(line) = line else { break };
        match talk_line(&line) {
            Some(TalkLine::Sentence(sentence)) => on_sentence(&sentence),
            Some(TalkLine::Done(reply)) => return reply,
            None => {}
        }
    }
    ApiResult { ok: false, status: 502, json: json!({ "error": "No answer" }) }
}

pub fn spawn_relay(app: AppHandle, hub: Arc<Hub>) {
    std::thread::spawn(move || relay(&app, &hub));
}

/// Keeps one `GET /events` stream open for the life of the app and forwards every event to the
/// windows. Reconnects with a growing pause (1 s up to 30 s) and re-reads `api.json` each time.
fn relay(app: &AppHandle, hub: &Hub) {
    let mut pause = 1u64;
    loop {
        let port = discovery::port();
        let Some(token) = hub.token() else {
            hub.update(app, |s| {
                s.connection = Connection::NoToken;
                s.port = port;
            });
            std::thread::sleep(Duration::from_secs(5));
            continue;
        };
        hub.update(app, |s| {
            s.connection = Connection::Connecting;
            s.port = port;
        });
        let reply = hub
            .stream
            .get(&format!("http://127.0.0.1:{port}/events"))
            .set("Authorization", &format!("Bearer {token}"))
            .set("Accept", "text/event-stream")
            .call();
        match reply {
            Ok(response) => {
                if read_stream(app, hub, response) {
                    pause = 1;
                }
            }
            Err(ureq::Error::Status(code, _)) => {
                log::line(&format!("events: HTTP {code}"));
                if code == 401 || code == 403 {
                    hub.forget_token();
                }
            }
            Err(_) => {}
        }
        hub.update(app, |s| {
            if s.connection != Connection::NoToken {
                s.connection = Connection::Offline;
            }
        });
        std::thread::sleep(Duration::from_secs(pause));
        pause = (pause * 2).min(30);
    }
}

/// Reads one open stream until it ends. Returns whether the server said `ready`.
fn read_stream(app: &AppHandle, hub: &Hub, response: ureq::Response) -> bool {
    let mut reader = BufReader::new(response.into_reader());
    let mut parser = SseParser::default();
    let mut line = String::new();
    let mut was_ready = false;
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => return was_ready,
            Ok(_) => {}
        }
        let Some(event) = parser.push_line(line.trim_end_matches(['\r', '\n'])) else {
            continue;
        };
        match event.name.as_str() {
            "ready" => {
                was_ready = true;
                hub.update(app, |s| s.connection = Connection::Live);
                log::line("events: live");
                hub.refresh_queue(app);
                hub.refresh_pause(app);
                hub.refresh_running(app);
            }
            "queue" => hub.refresh_queue(app),
            "run" => hub.refresh_running(app),
            "paused" => hub.update(app, |s| s.paused = Some(true)),
            "resumed" => hub.update(app, |s| s.paused = Some(false)),
            _ => {}
        }
        let data = serde_json::from_str(&event.data).unwrap_or(Value::String(event.data));
        let _ = app.emit("ocean-event", json!({ "type": event.name, "data": data }));
    }
}

#[cfg(test)]
mod tests {
    use super::{
        ApiResult, Hub, HubLists, ai_enabled, is_ask, known_provider, menu_providers, read_talk, valid_method,
        valid_path,
    };
    use serde_json::{Value, json};

    #[test]
    fn the_hub_keeps_a_good_list_and_says_when_it_changed() {
        let good = |json: Value| ApiResult { ok: true, status: 200, json };
        let mut slot = None;
        assert!(HubLists::keep(&mut slot, &good(json!({ "items": [{ "actionId": "a" }] })), "items"));
        assert_eq!(slot, Some(json!([{ "actionId": "a" }])));
        // The same list again is no change; a failed read or a reply without the list keeps it.
        assert!(!HubLists::keep(&mut slot, &good(json!({ "items": [{ "actionId": "a" }] })), "items"));
        assert!(!HubLists::keep(&mut slot, &ApiResult::failed(0), "items"));
        assert!(!HubLists::keep(&mut slot, &good(json!({ "error": "x" })), "items"));
        assert!(!HubLists::keep(&mut slot, &good(json!({ "items": "no" })), "items"));
        assert_eq!(slot, Some(json!([{ "actionId": "a" }])));
        // An emptied queue is a change.
        assert!(HubLists::keep(&mut slot, &good(json!({ "items": [] })), "items"));
        assert_eq!(slot, Some(json!([])));
    }

    #[test]
    fn only_post_ask_gets_the_long_timeout() {
        assert!(is_ask("/ask", "POST"));
        assert!(!is_ask("/ask", "GET"));
        assert!(!is_ask("/asking", "POST"));
        assert!(is_ask("/talk", "POST"));
        assert!(!is_ask("/talking", "POST"));
        assert!(is_ask("/talk/provider/test", "POST"));
        assert!(!is_ask("/talk/providers", "GET"));
    }

    #[test]
    fn a_streamed_talk_gives_its_sentences_then_the_reply() {
        let body = "{\"type\":\"sentence\",\"text\":\"هلا.\"}\n\nnot json\n{\"type\":\"sentence\",\"text\":\"Two.\"}\n\
                    {\"type\":\"reply\",\"say\":\"هلا. Two.\",\"action\":null,\"risky\":false}\n";
        let mut heard = Vec::new();
        let reply = read_talk(body.as_bytes(), &mut |s: &str| heard.push(s.to_string()));
        assert_eq!(heard, vec!["هلا.", "Two."]);
        assert_eq!(
            reply,
            ApiResult { ok: true, status: 200, json: json!({ "say": "هلا. Two.", "action": null, "risky": false }) }
        );
        let failed = read_talk("{\"type\":\"error\",\"error\":\"No answer\",\"reason\":\"timeout\"}\n".as_bytes(), &mut |_: &str| {});
        assert_eq!((failed.ok, failed.status, failed.json["reason"].as_str()), (false, 502, Some("timeout")));
        // Cut off before the reply: no answer, and the sentences already said stay said.
        let cut = read_talk("{\"type\":\"sentence\",\"text\":\"Half\"}\n".as_bytes(), &mut |_: &str| {});
        assert_eq!((cut.ok, cut.status), (false, 502));
        assert!(!is_ask("/queue", "POST"));
    }

    #[test]
    fn only_local_absolute_paths_pass() {
        assert!(valid_path("/overview"));
        assert!(valid_path("/runs/abc/cancel?x=1"));
        assert!(!valid_path("overview"));
        assert!(!valid_path("//evil.example/x"));
        assert!(!valid_path("/a b"));
        assert!(!valid_path("/a\nb"));
        assert!(!valid_path("/a\\b"));
    }

    #[test]
    fn methods_are_a_fixed_set() {
        assert!(valid_method("GET") && valid_method("DELETE"));
        assert!(!valid_method("get") && !valid_method("CONNECT"));
    }

    #[test]
    fn ai_switch_blocks_only_the_calls_that_need_a_model() {
        let hub = Hub::new();
        hub.set_ai_enabled(false);
        for (path, method) in [("/ask", "POST"), ("/talk", "POST"), ("/talk/provider/test", "POST")] {
            let reply = hub.request(path, method, None);
            assert!(!reply.ok);
            assert_eq!(reply.status, 409);
            assert_eq!(reply.json["off"], true);
        }
        let talk = hub.talk(json!({ "text": "hi" }), |_| {});
        assert_eq!(talk.status, 409);
        assert!(hub.ai_blocked());
        hub.set_ai_enabled(true);
        assert!(!hub.ai_blocked());
    }

    #[test]
    fn the_eye_menu_lists_only_known_providers_that_can_answer() {
        let listing = json!({ "providers": [
            { "id": "claude", "available": true, "selected": true },
            { "id": "codex", "available": false, "selected": false },
            { "id": "deepseek", "available": true, "selected": false },
            { "id": "evil", "available": true, "selected": false },
        ]});
        assert_eq!(
            menu_providers(&listing),
            vec![
                ("claude".to_string(), "Claude".to_string(), true),
                ("deepseek".to_string(), "DeepSeek".to_string(), false),
            ]
        );
        assert!(menu_providers(&json!({})).is_empty());
        assert!(known_provider("openrouter"));
        assert!(!known_provider("evil"));
        assert!(!known_provider(""));
    }

    #[test]
    fn ai_is_on_unless_the_setting_says_off() {
        let mut values = serde_json::Map::new();
        assert!(ai_enabled(&values));
        values.insert("ai.enabled".into(), json!(false));
        assert!(!ai_enabled(&values));
        values.insert("ai.enabled".into(), json!("no"));
        assert!(ai_enabled(&values));
    }
}
