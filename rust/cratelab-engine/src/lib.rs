//! CrateLab Engine — offline audio analysis and waveform-peaks sidecar.
//!
//! This crate is the CPU-heavy offline companion to CrateLab's live Web Audio
//! graph. Live playback/DSP stays in Chromium (native C++ Web Audio); the
//! sidecar handles analysis and peak extraction for files, exports, sample
//! imports and agent tooling.

#![forbid(unsafe_code)]

pub mod analyze;
pub mod dsp;
pub mod peaks;
pub mod wav;

use std::fmt;

/// Structured error carried through the library and reported by the CLI.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EngineError {
    /// Stable machine-readable code, e.g. `INVALID_WAV`, `IO_ERROR`.
    pub code: &'static str,
    pub message: String,
}

impl EngineError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl fmt::Display for EngineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for EngineError {}

pub use analyze::{analyze_wav, AnalysisReport};
pub use peaks::{compute_peaks, peaks_report, PeaksReport, MAX_BUCKETS};
pub use wav::{
    encode_wav_pcm16, parse_wav, raw_f32le_to_samples, read_wav, SampleFormat, WavData,
};
