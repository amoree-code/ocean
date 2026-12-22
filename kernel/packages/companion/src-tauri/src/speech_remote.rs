//! A voice the owner adopted (T-368): a speech server he runs on this Mac. The line is sent to it
//! and the WAV it answers with is returned. Nothing but a loopback address is ever called.
use serde_json::{json, Value};
use std::io::Read;
use std::time::Duration;

/// The setting's value for an adopted voice is this prefix and the capability name.
pub const PREFIX: &str = "adopted:";
const TIMEOUT: Duration = Duration::from_secs(8);
const MAX_WAV: u64 = 20 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub struct Remote {
    pub url: String,
    pub openai: bool,
    pub voice: Option<String>,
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
    let entry = listing["voices"].as_array()?.iter().find(|v| v["name"] == name)?;
    let url = entry["url"].as_str().filter(|u| loopback(u))?;
    Some(Remote {
        url: url.to_string(),
        openai: entry["protocol"] == "openai",
        voice: entry["voice"].as_str().map(str::to_string),
    })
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
}
