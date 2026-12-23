//! A speech server the owner adopted (T-368) and runs on this Mac. To speak, the line is sent and
//! the WAV it answers with is returned; to listen, the recording is sent and the text is returned.
//! Nothing but a loopback address is ever called.
use serde_json::{json, Value};
use std::io::Read;
use std::time::Duration;

/// The setting's value for an adopted voice is this prefix and the capability name.
pub const PREFIX: &str = "adopted:";
const TIMEOUT: Duration = Duration::from_secs(8);
const MAX_WAV: u64 = 20 * 1024 * 1024;
/// A recording can run to 30 seconds, and a CPU server takes a while with it.
const LISTEN_TIMEOUT: Duration = Duration::from_secs(60);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_TEXT: u64 = 256 * 1024;
const BOUNDARY: &str = "ocean-recording-7d3f9a1c5b";

#[derive(Debug, Clone, PartialEq)]
pub struct Remote {
    pub url: String,
    pub openai: bool,
    pub voice: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Listener {
    pub name: String,
    pub url: String,
    pub openai: bool,
    pub model: Option<String>,
}

/// Plain http to this computer, with no user part: checked again here, where the text leaves.
pub fn loopback(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("http://") else { return false };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    ["127.0.0.1", "localhost", "[::1]"].iter().any(|host| {
        authority.strip_prefix(host).is_some_and(|tail| {
            tail.is_empty() || tail.strip_prefix(':').is_some_and(|port| port.parse::<u16>().is_ok())
        })
    })
}

/// Picks the voice a setting names out of `GET /voices`.
pub fn find(listing: &Value, setting: &str) -> Option<Remote> {
    let name = setting.strip_prefix(PREFIX)?;
    let entry = listing["voices"].as_array()?.iter().find(|v| v["name"] == name && v["slot"] != "stt")?;
    let url = entry["url"].as_str().filter(|u| loopback(u))?;
    Some(Remote {
        url: url.to_string(),
        openai: entry["protocol"] == "openai",
        voice: entry["voice"].as_str().map(str::to_string),
    })
}

/// Picks the speech-to-text server a setting names out of `GET /voices`.
pub fn find_listener(listing: &Value, setting: &str) -> Option<Listener> {
    let name = setting.strip_prefix(PREFIX)?;
    let entry = listing["voices"].as_array()?.iter().find(|v| v["name"] == name && v["slot"] == "stt")?;
    let url = entry["url"].as_str().filter(|u| loopback(u))?;
    Some(Listener {
        name: name.to_string(),
        url: url.to_string(),
        openai: entry["protocol"] == "openai",
        model: entry["model"].as_str().map(str::to_string),
    })
}

/// 16 kHz mono 16-bit WAV, in memory: the recording is never written to disk.
fn wav(samples: &[f32], rate: u32) -> Vec<u8> {
    let data = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + samples.len() * 2);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // one channel
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data.to_le_bytes());
    for s in samples {
        out.extend_from_slice(&((s.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
    }
    out
}

fn form(listener: &Listener, recording: &[u8], lang: Option<&str>) -> Vec<u8> {
    let mut fields = vec![("response_format", "json")];
    if listener.openai {
        fields.push(("model", listener.model.as_deref().unwrap_or("whisper-1")));
        // Left out, an OpenAI-style server detects the language itself.
        if let Some(lang) = lang {
            fields.push(("language", lang));
        }
    } else {
        // Always sent: whisper.cpp's server assumes English when it is missing.
        fields.push(("language", lang.unwrap_or("auto")));
    }
    let mut body = Vec::with_capacity(recording.len() + 512);
    for (name, value) in fields {
        body.extend_from_slice(
            format!("--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n").as_bytes(),
        );
    }
    body.extend_from_slice(
        format!("--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\nContent-Type: audio/wav\r\n\r\n").as_bytes(),
    );
    body.extend_from_slice(recording);
    body.extend_from_slice(format!("\r\n--{BOUNDARY}--\r\n").as_bytes());
    body
}

/// What the server heard, as one line.
pub fn transcribe(listener: &Listener, samples: &[f32], rate: u32, lang: Option<&str>) -> Result<String, String> {
    if !loopback(&listener.url) {
        return Err("not a local address".into());
    }
    let path = if listener.openai { "/v1/audio/transcriptions" } else { "/inference" };
    let agent = ureq::AgentBuilder::new().redirects(0).timeout_connect(CONNECT_TIMEOUT).timeout(LISTEN_TIMEOUT).build();
    let response = agent
        .post(&format!("{}{path}", listener.url))
        .set("Content-Type", &format!("multipart/form-data; boundary={BOUNDARY}"))
        .send_bytes(&form(listener, &wav(samples, rate), lang))
        .map_err(|e| e.kind().to_string())?;
    if response.status() != 200 {
        return Err(format!("status {}", response.status()));
    }
    let mut answer = Vec::new();
    response.into_reader().take(MAX_TEXT + 1).read_to_end(&mut answer).map_err(|e| e.to_string())?;
    if answer.len() as u64 > MAX_TEXT {
        return Err("the answer is too large".into());
    }
    let answer: Value = serde_json::from_slice(&answer).map_err(|_| "the answer is not JSON".to_string())?;
    let text = answer["text"].as_str().ok_or("the answer has no text")?;
    Ok(text.split_whitespace().collect::<Vec<_>>().join(" "))
}

pub fn fetch(remote: &Remote, text: &str) -> Result<Vec<u8>, String> {
    fetch_within(remote, text, TIMEOUT, MAX_WAV)
}

fn fetch_within(remote: &Remote, text: &str, timeout: Duration, max: u64) -> Result<Vec<u8>, String> {
    if !loopback(&remote.url) {
        return Err("not a local address".into());
    }
    let (path, body) = if remote.openai {
        let voice = remote.voice.as_deref().unwrap_or("alloy");
        ("/v1/audio/speech", json!({ "model": "tts-1", "voice": voice, "input": text, "response_format": "wav" }))
    } else {
        let mut body = json!({ "text": text });
        if let Some(voice) = &remote.voice {
            body["voice"] = json!(voice);
        }
        ("/synthesize", body)
    };
    // No redirects: a local server must not be able to send the line somewhere else.
    let agent = ureq::AgentBuilder::new().redirects(0).timeout(timeout).build();
    let response = agent
        .post(&format!("{}{path}", remote.url))
        .send_json(body)
        .map_err(|e| e.kind().to_string())?;
    if response.status() != 200 {
        return Err(format!("status {}", response.status()));
    }
    let mut wav = Vec::new();
    response.into_reader().take(max + 1).read_to_end(&mut wav).map_err(|e| e.to_string())?;
    if wav.len() as u64 > max {
        return Err("the answer is too large".into());
    }
    if !wav.starts_with(b"RIFF") {
        return Err("the answer is not a WAV file".into());
    }
    Ok(wav)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;

    /// Answers one request with `reply` and returns the server's address.
    fn serve(reply: &'static [u8]) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            // The whole request first: closing on a half-sent one would fail the send instead.
            let mut request = Vec::new();
            let mut buf = [0u8; 4096];
            while !request.ends_with(b"}") {
                match socket.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => request.extend_from_slice(&buf[..n]),
                }
            }
            let _ = socket.write_all(reply);
        });
        url
    }

    fn piper(url: String) -> Remote {
        Remote { url, openai: false, voice: None }
    }

    #[test]
    fn only_this_computer_is_called() {
        assert!(loopback("http://127.0.0.1:5000"));
        assert!(loopback("http://localhost:5000/base"));
        assert!(loopback("http://[::1]:5000"));
        for url in ["https://127.0.0.1", "http://example.com", "http://127.0.0.1.example.com", "http://127.0.0.1:x"] {
            assert!(!loopback(url), "{url}");
        }
        // A user part would move the real host after the "at" sign.
        for host in ["localhost", "127.0.0.1:80"] {
            assert!(!loopback(&format!("http://{host}{}example.com", '@')));
        }
    }

    #[test]
    fn a_setting_names_an_approved_local_voice() {
        let listing = json!({ "voices": [
            { "name": "io.github.a/b", "url": "http://127.0.0.1:5000", "protocol": "piper" },
            { "name": "io.github.a/c", "url": "http://example.com", "protocol": "piper" },
        ]});
        assert_eq!(find(&listing, "adopted:io.github.a/b").unwrap().url, "http://127.0.0.1:5000");
        assert!(find(&listing, "adopted:io.github.a/c").is_none());
        assert!(find(&listing, "Majed").is_none());
    }

    #[test]
    fn a_wav_is_returned_and_anything_else_is_refused() {
        let ok = serve(b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nConnection: close\r\n\r\nRIFFdata");
        assert_eq!(fetch(&piper(ok), "hi").unwrap(), b"RIFFdata");
        let text = serve(b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\nnope");
        assert!(fetch(&piper(text), "hi").is_err());
        let moved = serve(b"HTTP/1.1 302 Found\r\nLocation: http://example.com/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        assert!(fetch(&piper(moved), "hi").is_err());
    }

    #[test]
    fn a_silent_server_or_an_oversized_answer_is_given_up() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let silent = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        assert!(fetch_within(&piper(silent), "hi", Duration::from_millis(200), MAX_WAV).is_err());
        let big = serve(b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nConnection: close\r\n\r\nRIFFdata");
        assert_eq!(fetch_within(&piper(big), "hi", TIMEOUT, 4).unwrap_err(), "the answer is too large");
    }

    /// Answers one upload with `reply`; the receiver gets the request that came in.
    fn hear(reply: &'static str) -> (Listener, std::sync::mpsc::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let (seen, request) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let end = format!("--{BOUNDARY}--\r\n");
            let mut got = Vec::new();
            let mut buf = [0u8; 4096];
            while !got.ends_with(end.as_bytes()) {
                match socket.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => got.extend_from_slice(&buf[..n]),
                }
            }
            let _ = seen.send(String::from_utf8_lossy(&got).into_owned());
            let _ = socket.write_all(reply.as_bytes());
        });
        (Listener { name: "a/b".into(), url, openai: false, model: None }, request)
    }

    #[test]
    fn the_recording_is_uploaded_and_the_text_comes_back_as_one_line() {
        let (server, request) = hear("HTTP/1.1 200 OK\r\nContent-Length: 28\r\nConnection: close\r\n\r\n{\"text\":\" hello\\n there \\n\"}");
        assert_eq!(transcribe(&server, &[0.0, 0.5], 16_000, None).unwrap(), "hello there");
        let sent = request.recv().unwrap();
        assert!(sent.starts_with("POST /inference "), "{sent}");
        assert!(sent.contains("name=\"language\"\r\n\r\nauto"), "{sent}");
        assert!(sent.contains("RIFF"), "{sent}");

        let openai = Listener { openai: true, model: Some("org/m".into()), ..server };
        let body = String::from_utf8_lossy(&form(&openai, b"x", None)).into_owned();
        assert!(body.contains("org/m") && !body.contains("name=\"language\""), "{body}");
        assert!(String::from_utf8_lossy(&form(&openai, b"x", Some("ar"))).contains("name=\"language\"\r\n\r\nar"));
    }

    #[test]
    fn a_redirect_a_bad_answer_and_a_far_address_are_refused() {
        let (moved, _keep) = hear("HTTP/1.1 302 Found\r\nLocation: http://example.com/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        assert!(transcribe(&moved, &[0.0], 16_000, None).is_err());
        let (junk, _keep) = hear("HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\nnope");
        assert!(transcribe(&junk, &[0.0], 16_000, None).is_err());
        let far = Listener { url: "http://example.com".into(), ..junk };
        assert_eq!(transcribe(&far, &[0.0], 16_000, None), Err("not a local address".into()));
    }

    #[test]
    fn a_voice_and_a_listener_are_never_taken_for_each_other() {
        let listing = json!({ "voices": [
            { "name": "a/speak", "slot": "tts", "url": "http://127.0.0.1:5000", "protocol": "piper" },
            { "name": "a/listen", "slot": "stt", "url": "http://127.0.0.1:8080", "protocol": "whisper" },
        ]});
        assert!(find(&listing, "adopted:a/listen").is_none());
        assert!(find_listener(&listing, "adopted:a/speak").is_none());
        assert!(!find_listener(&listing, "adopted:a/listen").unwrap().openai);
        assert!(find_listener(&listing, "turbo").is_none());
    }
}
