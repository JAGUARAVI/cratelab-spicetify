//! Waveform peak buckets (0..1) for fast overview rendering.

use serde::Serialize;

use crate::analyze::{ENGINE_NAME, ENGINE_VERSION};
use crate::dsp::round_to;
use crate::wav::WavData;
use crate::EngineError;

/// Hard cap on requested buckets so a hostile/buggy caller cannot ask the
/// sidecar to serialise unbounded JSON.
pub const MAX_BUCKETS: usize = 200_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeaksReport {
    pub engine: &'static str,
    pub engine_version: &'static str,
    pub sample_rate: u32,
    pub channels: u16,
    pub duration_sec: f64,
    pub frame_count: usize,
    pub bucket_count: usize,
    pub buckets: Vec<f64>,
}

/// Compute `buckets` peak values in `[0, 1]` where each bucket is the maximum
/// absolute sample amplitude across all channels in that frame range.
///
/// Frame ranges are split evenly over `[0, frames)` using integer arithmetic. A
/// bucket whose range would be empty (more buckets than frames) repeats the
/// single frame at its start position. Values are rounded to 4 decimals.
pub fn compute_peaks(wav: &WavData, buckets: usize) -> Result<Vec<f64>, EngineError> {
    if buckets == 0 || buckets > MAX_BUCKETS {
        return Err(EngineError::new(
            "INVALID_ARGS",
            format!("buckets must be between 1 and {MAX_BUCKETS} (got {buckets})"),
        ));
    }
    let channels = wav.channels as usize;
    let frames = wav.frames();
    let samples = &wav.samples;
    let mut out = Vec::with_capacity(buckets);
    if frames == 0 || channels == 0 {
        out.resize(buckets, 0.0);
        return Ok(out);
    }

    let total = frames as u128;
    let n = buckets as u128;
    for b in 0..buckets {
        let start = ((b as u128 * total) / n) as usize;
        let mut end = (((b + 1) as u128 * total) / n) as usize;
        if end <= start {
            end = start + 1;
        }
        let end = end.min(frames);
        let start = start.min(frames - 1);
        let mut peak = 0.0f32;
        for frame in start..end.max(start + 1).min(frames) {
            let base = frame * channels;
            for c in 0..channels {
                let a = samples[base + c].abs();
                if a > peak {
                    peak = a;
                }
            }
        }
        let clamped = (peak as f64).clamp(0.0, 1.0);
        out.push(round_to(clamped, 4));
    }
    Ok(out)
}

pub fn peaks_report(wav: &WavData, buckets: usize) -> Result<PeaksReport, EngineError> {
    let values = compute_peaks(wav, buckets)?;
    Ok(PeaksReport {
        engine: ENGINE_NAME,
        engine_version: ENGINE_VERSION,
        sample_rate: wav.sample_rate,
        channels: wav.channels,
        duration_sec: round_to(wav.duration_sec(), 3),
        frame_count: wav.frames(),
        bucket_count: buckets,
        buckets: values,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wav::SampleFormat;

    fn wav(samples: Vec<f32>, channels: u16) -> WavData {
        WavData {
            sample_rate: 48000,
            channels,
            bits_per_sample: 32,
            format: SampleFormat::Float,
            samples,
            clipped_hits: 0,
        }
    }

    #[test]
    fn buckets_follow_a_ramp() {
        // 100 mono frames ramping 0.0 -> 0.99.
        let samples: Vec<f32> = (0..100).map(|i| i as f32 / 100.0).collect();
        let peaks = compute_peaks(&wav(samples, 1), 10).unwrap();
        assert_eq!(peaks.len(), 10);
        for (i, p) in peaks.iter().enumerate() {
            assert!(*p >= 0.0 && *p <= 1.0);
            if i > 0 {
                assert!(peaks[i] > peaks[i - 1], "bucket peaks must increase: {:?}", peaks);
            }
        }
        // Last bucket covers frames 90..100 -> max 0.99.
        assert!((peaks[9] - 0.99).abs() < 1e-6);
        // First bucket covers frames 0..10 -> max 0.09.
        assert!((peaks[0] - 0.09).abs() < 1e-6);
    }

    #[test]
    fn buckets_use_max_across_channels_and_clamp() {
        // 4 stereo frames: |L| / |R| peaks are 0.1, 0.9, 0.2, 2.0.
        let samples = vec![
            0.1, 0.05, // frame 0
            -0.3, 0.9, // frame 1
            0.2, -0.05, // frame 2
            2.0, -1.5, // frame 3 (over full scale)
        ];
        let peaks = compute_peaks(&wav(samples, 2), 2).unwrap();
        assert_eq!(peaks, vec![0.9, 1.0]);
    }

    #[test]
    fn more_buckets_than_frames_repeats_frames() {
        let samples = vec![0.1, 0.2, 0.3, 0.4, 0.5, 0.6]; // 1 channel, 6 frames
        let peaks = compute_peaks(&wav(samples, 1), 4).unwrap();
        assert_eq!(peaks.len(), 4);
        // ranges: 0..1 -> 0.1 ; 1..3 -> 0.3 ; 3..4 -> 0.4 ; 4..6 -> 0.6
        assert_eq!(peaks, vec![0.1, 0.3, 0.4, 0.6]);

        let short = compute_peaks(&wav(vec![0.25, 0.75], 1), 5).unwrap();
        assert_eq!(short.len(), 5);
        assert!(short.iter().all(|&v| v == 0.25 || v == 0.75));
        assert_eq!(short[4], 0.75);
    }

    #[test]
    fn empty_audio_yields_zero_buckets() {
        let peaks = compute_peaks(&wav(vec![], 2), 8).unwrap();
        assert_eq!(peaks, vec![0.0; 8]);
    }

    #[test]
    fn rejects_invalid_bucket_counts() {
        let w = wav(vec![0.1, 0.2], 1);
        assert_eq!(compute_peaks(&w, 0).unwrap_err().code, "INVALID_ARGS");
        assert_eq!(
            compute_peaks(&w, MAX_BUCKETS + 1).unwrap_err().code,
            "INVALID_ARGS"
        );
        assert_eq!(compute_peaks(&w, MAX_BUCKETS).unwrap().len(), MAX_BUCKETS);
    }

    #[test]
    fn report_serializes_with_camel_case_fields() {
        let report = peaks_report(&wav(vec![0.5, -0.5, 0.25, -0.25], 2), 2).unwrap();
        let v = serde_json::to_value(&report).unwrap();
        assert_eq!(v["engine"], "cratelab-engine");
        assert_eq!(v["bucketCount"], 2);
        assert_eq!(v["frameCount"], 2);
        assert_eq!(v["channels"], 2);
        assert_eq!(v["buckets"][0], 0.5);
        assert_eq!(v["buckets"][1], 0.25);
    }

    #[test]
    fn sine_peaks_are_consistent_with_amplitude() {
        let frames = 4800;
        let samples: Vec<f32> = (0..frames)
            .map(|i| (0.4 * (2.0 * std::f64::consts::PI * 440.0 * i as f64 / 48000.0).sin()) as f32)
            .collect();
        let peaks = compute_peaks(&wav(samples, 1), 128).unwrap();
        assert_eq!(peaks.len(), 128);
        for p in &peaks {
            assert!(*p > 0.0 && *p <= 0.4001, "peak {p}");
        }
        let max = peaks.iter().fold(0.0f64, |a, &b| a.max(b));
        assert!((max - 0.4).abs() < 0.005, "max bucket {max}");
    }
}
