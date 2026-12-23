//! Tells speech from other noise while the eye listens for its name (T-368, the vad slot). A small
//! Silero model run by whisper.cpp inside the app: the always-open microphone's audio is never
//! handed to another program. Without the pack, or if it fails, loudness decides as before.
use crate::log;
use std::path::Path;
use whisper_rs::{WhisperVadContext, WhisperVadContextParams};

/// The pack's id and file in the voice packs folder.
pub const PACK: &str = "detector";
pub const FILE: &str = "ggml-silero-v6.2.0.bin";

/// Samples the model reads at a time, at 16 kHz.
const CHUNK: usize = 512;
/// The model forgets everything between calls, so it is given this much each time (about 0.5 s).
const WINDOW: usize = CHUNK * 16;
/// New audio before the model runs again; with the loop's 30 ms frames that is every 90 ms.
const EVERY: usize = CHUNK * 2;
/// Under this level there is nothing to judge, so the model is not run: well under the loudness
/// gate, so quiet speech still reaches it.
const SILENT: f32 = 0.003;
const THRESHOLD: f32 = 0.5;

pub struct Detector {
    ctx: WhisperVadContext,
    window: Vec<f32>,
    fresh: usize,
    speech: bool,
}

impl Detector {
    pub fn load(path: &Path) -> Result<Self, String> {
        // Without this whisper.cpp prints several lines on every run of the model.
        whisper_rs::install_logging_hooks();
        let mut params = WhisperVadContextParams::default();
        params.set_n_threads(1);
        params.set_use_gpu(false);
        let ctx = WhisperVadContext::new(&path.to_string_lossy(), params).map_err(|e| e.to_string())?;
        Ok(Self { ctx, window: vec![0.0; WINDOW], fresh: 0, speech: false })
    }

    /// Whether the audio now ending with `frame` (16 kHz mono) is speech. None when the model
    /// failed, so the caller falls back to loudness.
    pub fn speech(&mut self, frame: &[f32]) -> Option<bool> {
        self.window.extend_from_slice(frame);
        let extra = self.window.len().saturating_sub(WINDOW);
        self.window.drain(..extra);
        self.fresh += frame.len();
        let level = (frame.iter().map(|s| s * s).sum::<f32>() / frame.len().max(1) as f32).sqrt();
        if level < SILENT {
            self.speech = false;
            return Some(false);
        }
        if self.fresh >= EVERY {
            if let Err(e) = self.ctx.detect_speech(&self.window) {
                log::line(&format!("wake: speech detector failed: {e}"));
                return None;
            }
            // The chunks that hold audio not judged before.
            let probs = self.ctx.probabilities();
            let newest = self.fresh.div_ceil(CHUNK).min(probs.len());
            self.speech = probs[probs.len() - newest..].iter().any(|&p| p >= THRESHOLD);
            self.fresh = 0;
        }
        Some(self.speech)
    }
}
