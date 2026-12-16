//! Acoustic analysis report compatible with CrateLab's JS `AudioAnalyzer`.

use serde::Serialize;

use crate::dsp::{
    channel_zero, estimate_pitch_hz, freq_to_note_name, integrated_lufs, round_to,
    spectrum_profile, true_peak_linear, SpectrumProfile, BAND_NAMES, LOUDNESS_METHOD,
    TRUE_PEAK_METHOD,
};
use crate::wav::WavData;

pub const ENGINE_NAME: &str = "cratelab-engine";
pub const ENGINE_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const LOUDNESS_FLOOR_DB: f64 = -96.0;
pub const SILENCE_LUFS_FLOOR: f64 = -70.0;

/// Six CrateLab spectral bands, serialized with the exact JS field names.
#[derive(Debug, Clone, Serialize)]
pub struct SpectralBandsPct {
    #[serde(rename = "sub_20_60Hz")]
    pub sub_20_60_hz: f64,
    #[serde(rename = "bass_60_250Hz")]
    pub bass_60_250_hz: f64,
    #[serde(rename = "lowMid_250_800Hz")]
    pub low_mid_250_800_hz: f64,
    #[serde(rename = "midVocal_800_2500Hz")]
    pub mid_vocal_800_2500_hz: f64,
    #[serde(rename = "presence_2500_6000Hz")]
    pub presence_2500_6000_hz: f64,
    #[serde(rename = "air_6000_16000Hz")]
    pub air_6000_16000_hz: f64,
}

impl SpectralBandsPct {
    fn from_array(v: [f64; 6]) -> Self {
        Self {
            sub_20_60_hz: v[0],
            bass_60_250_hz: v[1],
            low_mid_250_800_hz: v[2],
            mid_vocal_800_2500_hz: v[3],
            presence_2500_6000_hz: v[4],
            air_6000_16000_hz: v[5],
        }
    }

    pub fn values(&self) -> [f64; 6] {
        [
            self.sub_20_60_hz,
            self.bass_60_250_hz,
            self.low_mid_250_800_hz,
            self.mid_vocal_800_2500_hz,
            self.presence_2500_6000_hz,
            self.air_6000_16000_hz,
        ]
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisReport {
    pub engine: &'static str,
    pub engine_version: &'static str,

    // --- file / format ---
    pub duration_sec: f64,
    pub sample_rate: u32,
    pub channels: u16,
    pub bits_per_sample: u16,
    pub sample_format: &'static str,
    pub frame_count: usize,

    // --- level / dynamics ---
    pub peak_dbfs: f64,
    pub sample_peak_db: f64,
    pub true_peak_db: f64,
    pub true_peak_method: &'static str,
    pub rms_dbfs: f64,
    pub crest_factor_db: f64,
    pub integrated_lufs: f64,
    pub loudness_method: &'static str,

    // --- clipping / silence ---
    pub clipped_samples: usize,
    pub clipping_pct: f64,
    pub is_clipping: bool,
    pub is_silent: bool,

    // --- stereo / spectral / pitch ---
    pub stereo_width_pct: f64,
    pub spectral_centroid_hz: f64,
    pub spectral_bands_pct: SpectralBandsPct,
    pub spectral_windows: usize,
    pub estimated_pitch: Option<String>,
    pub estimated_pitch_hz: Option<f64>,

    // --- narrative helpers mirrored from the JS analyzer ---
    pub tonal_summary: String,
    pub mix_notes: Vec<String>,
}

fn db_floor(linear: f64) -> f64 {
    if linear > 1e-6 {
        round_to(20.0 * linear.log10(), 1)
    } else {
        LOUDNESS_FLOOR_DB
    }
}

fn tonal_summary(rms_linear: f64, centroid_hz: f64) -> &'static str {
    if rms_linear < 0.005 {
        "Silent / Very Quiet"
    } else if centroid_hz < 950.0 {
        "Dark, warm & hazy (Don Toliver / Midnight territory)"
    } else if centroid_hz > 2400.0 {
        "Bright, airy & crisp (Graduation / Stadium territory)"
    } else {
        "Warm & balanced midrange"
    }
}

fn mix_notes(
    peak: f64,
    rms_linear: f64,
    rms_dbfs: f64,
    stereo_width_pct: f64,
    bands: &SpectralBandsPct,
) -> Vec<String> {
    let mut notes: Vec<String> = Vec::new();
    if peak >= 0.98 {
        notes.push("Clipping detected — reduce Master Out volume or enable Soft Limiter.".to_string());
    }
    if rms_dbfs < -26.0 && rms_linear > 0.002 {
        notes.push("Overall level is quiet — boost Punch Compressor makeup gain.".to_string());
    }
    if bands.low_mid_250_800_hz > 34.0 {
        notes.push(
            "Heavy low-mid buildup (250–800Hz) — consider cutting low-mids or adding a high-pass filter."
                .to_string(),
        );
    }
    if bands.mid_vocal_800_2500_hz < 12.0 {
        notes.push("Vocal/melody presence is recessed — boost Vocal Mid-Side center or Mid EQ.".to_string());
    }
    if stereo_width_pct < 15.0 {
        notes.push("Very narrow/mono stereo image — try Juno Chorus or Ping-Pong Delay for width.".to_string());
    }
    if notes.is_empty() {
        notes.push("Clean headroom and well-balanced spectrum.".to_string());
    }
    notes
}

/// Analyse decoded WAV data and return a JSON-ready report.
pub fn analyze_wav(wav: &WavData) -> AnalysisReport {
    let sr = wav.sample_rate;
    let channels = wav.channels as usize;
    let frames = wav.frames();
    let samples = &wav.samples;

    let mut peak: f64 = 0.0;
    let mut sum_sq: f64 = 0.0;
    let mut mid_sq: f64 = 0.0;
    let mut side_sq: f64 = 0.0;

    if channels == 1 {
        for i in 0..frames {
            let l = samples[i] as f64;
            let abs = l.abs();
            if abs > peak {
                peak = abs;
            }
            sum_sq += l * l;
            // R == L: mid = L, side = 0 (matches the JS analyzer's stereoWidthPct = 0).
            mid_sq += l * l;
        }
    } else {
        for i in 0..frames {
            let base = i * channels;
            let l = samples[base] as f64;
            let r = samples[base + 1] as f64;
            let abs = l.abs().max(r.abs());
            if abs > peak {
                peak = abs;
            }
            let m = (l + r) * 0.5;
            let s = (l - r) * 0.5;
            mid_sq += m * m;
            side_sq += s * s;
            // Stereo uses the JS analyzer's mean of L/R powers; additional
            // surround channels contribute to the average level and peak.
            let mut frame_sq = l * l + r * r;
            for c in 2..channels {
                let v = samples[base + c] as f64;
                let a = v.abs();
                if a > peak {
                    peak = a;
                }
                frame_sq += v * v;
            }
            sum_sq += if channels == 2 {
                frame_sq * 0.5
            } else {
                frame_sq / channels as f64
            };
        }
    }

    let rms = if frames > 0 {
        (sum_sq / frames as f64).sqrt()
    } else {
        0.0
    };

    let peak_dbfs = db_floor(peak);
    let rms_dbfs = db_floor(rms);
    let crest_factor_db = round_to((peak_dbfs - rms_dbfs).max(0.0), 1);

    let stereo_width_pct = if channels == 1 {
        0.0
    } else {
        let mid_rms = (mid_sq / frames.max(1) as f64).sqrt();
        let side_rms = (side_sq / frames.max(1) as f64).sqrt();
        round_to(
            (side_rms / (mid_rms + side_rms + 1e-6) * 200.0).min(100.0),
            1,
        )
    };

    // True-peak interpolation and BS.1770 loudness are independent and are the
    // two most expensive stages, so run them concurrently on two cores.
    let (true_peak, lufs) = std::thread::scope(|scope| {
        let tp_handle = scope.spawn(|| true_peak_linear(wav));
        let lufs = integrated_lufs(wav);
        let tp = match tp_handle.join() {
            Ok(v) => v,
            Err(_) => true_peak_linear(wav),
        };
        (tp, lufs)
    });
    let true_peak_db = if true_peak > 1e-6 {
        round_to(20.0 * true_peak.log10(), 2)
    } else {
        LOUDNESS_FLOOR_DB
    };

    let mono = channel_zero(wav);
    let SpectrumProfile {
        centroid_hz,
        bands_pct,
        windows_used,
    } = spectrum_profile(&mono, sr);
    let bands = SpectralBandsPct::from_array(bands_pct);

    let pitch_hz = estimate_pitch_hz(&mono, sr);
    let estimated_pitch = pitch_hz.and_then(freq_to_note_name);

    let clipped_samples = wav.clipped_hits;
    let total_channel_samples = frames.saturating_mul(channels);
    let clipping_pct = if total_channel_samples > 0 {
        round_to(clipped_samples as f64 / total_channel_samples as f64 * 100.0, 4)
    } else {
        0.0
    };
    // `isClipping` keeps the JS analyzer's -0.02 dBFS threshold so existing UI
    // behaviour is unchanged, and also trips when true codec-ceiling hits exist.
    let is_clipping = peak >= 0.98 || clipped_samples > 0;
    let is_silent = rms < 0.004;

    let tonal_summary = tonal_summary(rms, centroid_hz).to_string();
    let notes = mix_notes(peak, rms, rms_dbfs, stereo_width_pct, &bands);

    AnalysisReport {
        engine: ENGINE_NAME,
        engine_version: ENGINE_VERSION,
        duration_sec: round_to(wav.duration_sec(), 2),
        sample_rate: sr,
        channels: wav.channels,
        bits_per_sample: wav.bits_per_sample,
        sample_format: wav.format.as_str(),
        frame_count: frames,
        peak_dbfs,
        sample_peak_db: peak_dbfs,
        true_peak_db,
        true_peak_method: TRUE_PEAK_METHOD,
        rms_dbfs,
        crest_factor_db,
        integrated_lufs: lufs,
        loudness_method: LOUDNESS_METHOD,
        clipped_samples,
        clipping_pct,
        is_clipping,
        is_silent,
        stereo_width_pct,
        spectral_centroid_hz: centroid_hz,
        spectral_bands_pct: bands,
        spectral_windows: windows_used,
        estimated_pitch,
        estimated_pitch_hz: pitch_hz.map(|hz| round_to(hz, 2)),
        tonal_summary,
        mix_notes: notes,
    }
}

/// Ensure the band-name constants and serialized struct stay in lockstep.
pub fn band_names() -> [&'static str; 6] {
    BAND_NAMES
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wav::{parse_wav, SampleFormat};
    use serde_json::Value;
    use std::f64::consts::PI;

    fn make_sine(freq: f64, amp: f64, sr: u32, frames: usize, channels: u16, phase_r: f64) -> Vec<f32> {
        let mut out = Vec::with_capacity(frames * channels as usize);
        for i in 0..frames {
            let t = 2.0 * PI * freq * i as f64 / sr as f64;
            let l = (amp * t.sin()) as f32;
            out.push(l);
            if channels >= 2 {
                let r = (amp * (t + phase_r).sin()) as f32;
                out.push(r);
            }
        }
        out
    }

    fn wav_from(samples: Vec<f32>, sr: u32, channels: u16) -> WavData {
        WavData {
            sample_rate: sr,
            channels,
            bits_per_sample: 32,
            format: SampleFormat::Float,
            samples,
            clipped_hits: 0,
        }
    }

    #[test]
    fn silent_stereo_is_reported_as_silent() {
        let wav = wav_from(vec![0.0; 4800 * 2], 48000, 2);
        let r = analyze_wav(&wav);
        assert!(r.is_silent);
        assert!(!r.is_clipping);
        assert_eq!(r.peak_dbfs, -96.0);
        assert_eq!(r.rms_dbfs, -96.0);
        assert_eq!(r.sample_peak_db, -96.0);
        assert_eq!(r.true_peak_db, -96.0);
        assert_eq!(r.crest_factor_db, 0.0);
        assert_eq!(r.integrated_lufs, -70.0);
        assert_eq!(r.clipped_samples, 0);
        assert_eq!(r.stereo_width_pct, 0.0);
        assert_eq!(r.spectral_centroid_hz, 0.0);
        assert_eq!(r.spectral_bands_pct.values(), [0.0; 6]);
        assert_eq!(r.estimated_pitch, None);
        assert_eq!(r.estimated_pitch_hz, None);
        assert_eq!(r.tonal_summary, "Silent / Very Quiet");
    }

    #[test]
    fn empty_wav_is_silent_without_panicking() {
        let wav = wav_from(vec![], 44100, 2);
        let r = analyze_wav(&wav);
        assert_eq!(r.duration_sec, 0.0);
        assert_eq!(r.frame_count, 0);
        assert!(r.is_silent);
        assert_eq!(r.peak_dbfs, -96.0);
        assert_eq!(r.integrated_lufs, -70.0);
    }

    #[test]
    fn mono_220hz_sine_levels_and_pitch() {
        let sr = 48000;
        let frames = 48000;
        let amp = 0.5f32;
        let data = make_sine(220.0, amp as f64, sr, frames, 1, 0.0);
        let wav = wav_from(data, sr, 1);
        let r = analyze_wav(&wav);
        assert_eq!(r.duration_sec, 1.0);
        assert_eq!(r.sample_rate, 48000);
        assert_eq!(r.channels, 1);
        assert_eq!(r.estimated_pitch.as_deref(), Some("A3"));
        assert!((r.estimated_pitch_hz.unwrap() - 220.0).abs() < 0.5);
        // peak = 0.5 -> -6.02 dBFS (rounded to -6.0)
        assert!((r.peak_dbfs + 6.02).abs() < 0.1, "peak {}", r.peak_dbfs);
        assert_eq!(r.sample_peak_db, r.peak_dbfs);
        // rms = 0.5/sqrt(2) -> -9.03 dBFS
        assert!((r.rms_dbfs + 9.03).abs() < 0.1, "rms {}", r.rms_dbfs);
        assert!((r.crest_factor_db - 3.0).abs() < 0.2, "crest {}", r.crest_factor_db);
        // 220 Hz is dominated by the bass band (some 1024-point Hann main-lobe
        // leakage lands in low-mid, matching the JS probe analyzer); the
        // centroid still sits close to 220 Hz.
        assert!(r.spectral_bands_pct.bass_60_250_hz > 70.0);
        assert!(r.spectral_bands_pct.bass_60_250_hz > r.spectral_bands_pct.low_mid_250_800_hz);
        assert!((r.spectral_centroid_hz - 220.0).abs() < 15.0, "centroid {}", r.spectral_centroid_hz);
        assert_eq!(r.stereo_width_pct, 0.0);
        assert!(!r.is_clipping);
        assert!(!r.is_silent);
        // Mono 220 Hz sine at -6 dBFS peak: K-weighting attenuates lows slightly,
        // so LUFS lands a little below the unweighted RMS+3 dB sum.
        assert!(r.integrated_lufs < -8.0 && r.integrated_lufs > -14.0, "lufs {}", r.integrated_lufs);
    }

    #[test]
    fn stereo_width_extremes() {
        let sr = 48000;
        let frames = 4800;
        // Identical channels -> mono image -> 0%.
        let same = make_sine(440.0, 0.5, sr, frames, 2, 0.0);
        let r_same = analyze_wav(&wav_from(same, sr, 2));
        assert_eq!(r_same.stereo_width_pct, 0.0);

        // L = -R (pure side signal) -> 100%.
        let mut anti = Vec::with_capacity(frames * 2);
        for i in 0..frames {
            let l = (0.5 * (2.0 * PI * 440.0 * i as f64 / sr as f64).sin()) as f32;
            anti.push(l);
            anti.push(-l);
        }
        let r_anti = analyze_wav(&wav_from(anti, sr, 2));
        assert_eq!(r_anti.stereo_width_pct, 100.0);

        // R lags L by 60 degrees: mid/side RMS ratio is cos(30):sin(30), which
        // lands between mono and fully decorrelated under the JS formula.
        let wide = make_sine(440.0, 0.5, sr, frames, 2, PI / 3.0);
        let r_wide = analyze_wav(&wav_from(wide, sr, 2));
        assert!(r_wide.stereo_width_pct > 60.0 && r_wide.stereo_width_pct < 90.0, "{}", r_wide.stereo_width_pct);
    }

    #[test]
    fn clipping_detection_for_float_and_integer() {
        // Float samples beyond full scale count individually and set isClipping.
        let mut samples = make_sine(1000.0, 0.2, 48000, 4800, 1, 0.0);
        samples[10] = 1.2;
        samples[20] = -1.0;
        let mut wav = wav_from(samples, 48000, 1);
        wav.clipped_hits = 2;
        let r = analyze_wav(&wav);
        assert_eq!(r.clipped_samples, 2);
        assert!(r.is_clipping);
        assert!(r.true_peak_db > 0.0, "true peak {} should exceed 0 dBTP", r.true_peak_db);

        // Soft-knee near full scale (peak 0.985) trips isClipping like the JS analyzer.
        let hot = make_sine(1000.0, 0.985, 48000, 4800, 1, 0.0);
        let r_hot = analyze_wav(&wav_from(hot, 48000, 1));
        assert_eq!(r_hot.clipped_samples, 0);
        assert!(r_hot.is_clipping);
    }

    #[test]
    fn json_shape_matches_cratelab_fields() {
        let sr = 48000;
        let frames = 9600;
        let data = make_sine(220.0, 0.25, sr, frames, 2, 0.5);
        let report = analyze_wav(&wav_from(data, sr, 2));
        let value = serde_json::to_value(&report).unwrap();
        let obj = value.as_object().unwrap();

        for key in [
            "engine",
            "engineVersion",
            "durationSec",
            "sampleRate",
            "channels",
            "peakDbfs",
            "rmsDbfs",
            "crestFactorDb",
            "truePeakDb",
            "truePeakMethod",
            "integratedLufs",
            "samplePeakDb",
            "clippedSamples",
            "isClipping",
            "isSilent",
            "stereoWidthPct",
            "spectralCentroidHz",
            "spectralBandsPct",
            "estimatedPitch",
            "tonalSummary",
            "mixNotes",
        ] {
            assert!(obj.contains_key(key), "missing JSON key {key}");
        }

        let bands = obj["spectralBandsPct"].as_object().unwrap();
        let mut keys: Vec<&str> = bands.keys().map(|s| s.as_str()).collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            vec![
                "air_6000_16000Hz",
                "bass_60_250Hz",
                "lowMid_250_800Hz",
                "midVocal_800_2500Hz",
                "presence_2500_6000Hz",
                "sub_20_60Hz",
            ]
        );
        let sum: f64 = bands.values().map(|v| v.as_f64().unwrap()).sum();
        assert!((sum - 100.0).abs() <= 0.15, "band sum {sum}");
        assert_eq!(obj["sampleRate"], 48000);
        assert_eq!(obj["channels"], 2);
        assert_eq!(obj["durationSec"], 0.2);
        assert_eq!(obj["estimatedPitch"], "A3");
        assert_eq!(obj["isSilent"], false);
        assert_eq!(obj["isClipping"], false);
        assert_eq!(obj["mixNotes"].as_array().unwrap().len(), 1);
        // Non-finite numbers must never leak into JSON.
        for v in obj.values() {
            if let Some(n) = v.as_f64() {
                assert!(n.is_finite(), "non-finite number in report");
            }
        }
        let _ = BAND_NAMES;
    }

    #[test]
    fn analyzed_pcm_wav_end_to_end() {
        // Build a 16-bit stereo WAV and run the full decode -> analyze path.
        let sr = 44100u32;
        let frames = 4410usize;
        let mut payload = Vec::with_capacity(frames * 4);
        for i in 0..frames {
            let t = 2.0 * PI * 440.0 * i as f64 / sr as f64;
            let l = (0.5 * t.sin() * 32767.0) as i16;
            let r = (0.5 * (t + 0.7).sin() * 32767.0) as i16;
            payload.extend_from_slice(&l.to_le_bytes());
            payload.extend_from_slice(&r.to_le_bytes());
        }
        let mut wav_bytes = Vec::new();
        wav_bytes.extend_from_slice(b"RIFF");
        wav_bytes.extend_from_slice(&(36 + payload.len() as u32).to_le_bytes());
        wav_bytes.extend_from_slice(b"WAVE");
        wav_bytes.extend_from_slice(b"fmt ");
        wav_bytes.extend_from_slice(&16u32.to_le_bytes());
        wav_bytes.extend_from_slice(&1u16.to_le_bytes());
        wav_bytes.extend_from_slice(&2u16.to_le_bytes());
        wav_bytes.extend_from_slice(&sr.to_le_bytes());
        wav_bytes.extend_from_slice(&(sr * 4).to_le_bytes());
        wav_bytes.extend_from_slice(&4u16.to_le_bytes());
        wav_bytes.extend_from_slice(&16u16.to_le_bytes());
        wav_bytes.extend_from_slice(b"data");
        wav_bytes.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        wav_bytes.extend_from_slice(&payload);

        let wav = parse_wav(&wav_bytes).unwrap();
        let r = analyze_wav(&wav);
        assert_eq!(r.sample_rate, 44100);
        assert_eq!(r.channels, 2);
        assert_eq!(r.duration_sec, 0.1);
        assert_eq!(r.estimated_pitch.as_deref(), Some("A4"));
        assert!((r.peak_dbfs + 6.02).abs() < 0.1);
        assert!(r.stereo_width_pct > 5.0 && r.stereo_width_pct < 60.0);
        assert!(r.spectral_bands_pct.low_mid_250_800_hz > 90.0);
        assert!(!r.is_clipping);
        let json = serde_json::to_string(&r).unwrap();
        let parsed: Value = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed["estimatedPitch"], "A4");
    }
}
