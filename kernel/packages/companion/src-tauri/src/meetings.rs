//! Meetings (T-355): record and stop through the `minutes` command. The app starts it, so macOS
//! asks for the microphone in Ocean's name. minutes does the recording, the transcript and the
//! Markdown file; Ocean only reads that file.

use serde_json::{json, Value};
use std::fs::File;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, SystemTime};

/// An app started from the Finder has a short PATH, so the usual install places are looked at.
fn binary() -> Option<PathBuf> {
    let home = PathBuf::from(std::env::var_os("HOME")?);
    [
        home.join(".local/bin/minutes"),
        home.join(".cargo/bin/minutes"),
        PathBuf::from("/opt/homebrew/bin/minutes"),
        PathBuf::from("/usr/local/bin/minutes"),
    ]
    .into_iter()
    .find(|path| path.is_file())
}

fn command(args: &[&str]) -> Result<Command, String> {
    let mut command = Command::new(binary().ok_or("minutes is not installed")?);
    command.args(args).stdin(Stdio::null());
    // minutes finds ffmpeg on the PATH.
    command.env("PATH", "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin");
    Ok(command)
}

/// How long the running recording has been going. The `duration_secs` of `minutes status` stays
/// near zero, so this is the age of the file minutes writes when it starts.
fn elapsed() -> Option<f64> {
    let home = PathBuf::from(std::env::var_os("HOME")?);
    age(&home.join(".minutes/recording-start.txt"), SystemTime::now())
}

fn age(file: &Path, now: SystemTime) -> Option<f64> {
    let started = std::fs::metadata(file).ok()?.modified().ok()?;
    Some(now.duration_since(started).ok()?.as_secs_f64())
}

/// The part of `minutes status` the page needs.
fn summary(status: &Value, seconds: Option<f64>) -> Value {
    json!({
        "installed": true,
        "recording": status["recording"].as_bool().unwrap_or(false),
        "processing": status["processing"].as_bool().unwrap_or(false),
        "seconds": seconds,
    })
}

/// The last line minutes wrote, which is where it says why it stopped.
fn reason(output: &str) -> String {
    output
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("minutes stopped without saying why")
        .to_string()
}

fn status() -> Result<Value, String> {
    if binary().is_none() {
        return Ok(json!({ "installed": false, "recording": false, "processing": false }));
    }
    let output = command(&["status"])?.output().map_err(|e| e.to_string())?;
    let status = serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())?;
    Ok(summary(&status, elapsed()))
}

fn record(log: PathBuf) -> Result<(), String> {
    let file = File::create(&log).map_err(|e| e.to_string())?;
    let errors = file.try_clone().map_err(|e| e.to_string())?;
    // `room`: the microphone only. Without it a running call app makes minutes refuse.
    let mut child = command(&["record", "--intent", "room"])?
        .stdout(file)
        .stderr(errors)
        .spawn()
        .map_err(|e| e.to_string())?;
    // A refusal (no microphone, no model, already recording) ends it at once.
    for _ in 0..15 {
        std::thread::sleep(Duration::from_millis(100));
        if child.try_wait().map_err(|e| e.to_string())?.is_some() {
            return Err(reason(&std::fs::read_to_string(&log).unwrap_or_default()));
        }
    }
    std::thread::spawn(move || child.wait());
    Ok(())
}

fn stop() -> Result<(), String> {
    let output = command(&["stop"])?.output().map_err(|e| e.to_string())?;
    if output.status.success() {
        Ok(())
    } else {
        Err(reason(&String::from_utf8_lossy(&output.stderr)))
    }
}

async fn background<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn meeting_status() -> Result<Value, String> {
    background(status).await
}

#[tauri::command]
pub async fn meeting_record(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    background(move || record(dir.join("meeting-record.log"))).await
}

#[tauri::command]
pub async fn meeting_stop() -> Result<(), String> {
    background(stop).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_keeps_only_what_the_page_shows() {
        let out = summary(&json!({ "recording": true, "duration_secs": 0.08, "wav_path": "/x" }), Some(12.0));
        assert_eq!(
            out,
            json!({ "installed": true, "recording": true, "processing": false, "seconds": 12.0 })
        );
    }

    #[test]
    fn a_recording_is_as_old_as_its_start_file() {
        let file = std::env::temp_dir().join(format!("ocean-start-{}", std::process::id()));
        std::fs::write(&file, "x").unwrap();
        let started = std::fs::metadata(&file).unwrap().modified().unwrap();
        assert_eq!(age(&file, started + Duration::from_secs(65)), Some(65.0));
        std::fs::remove_file(&file).unwrap();
        assert_eq!(age(&file, started), None);
    }

    #[test]
    fn the_reason_is_the_last_line_written() {
        assert_eq!(reason("starting\nError: no microphone\n\n"), "Error: no microphone");
        assert_eq!(reason(""), "minutes stopped without saying why");
    }
}
