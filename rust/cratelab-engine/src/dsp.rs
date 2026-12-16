//! DSP building blocks: true-peak estimation, BS.1770 loudness, spectral
//! profile, pitch estimation and note naming.

use std::f64::consts::PI;

use ebur128::{EbuR128, Mode};

use crate::wav::WavData;

pub const TRUE_PEAK_METHOD: &str =
    "4x oversampled polyphase windowed-sinc FIR (32 taps/phase, 4-term Blackman-Harris window)";
pub const LOUDNESS_METHOD: &str =
    "ITU-R BS.1770-4 / EBU R128 integrated loudness via ebur128 (K-weighting, 400 ms blocks, -70 LUFS absolute / -10 LU relative gating); clips under 400 ms are zero-padded";

/// Analysis window length used by CrateLab's 48-probe spectral profile.
pub const SPECTRUM_WINDOW_SIZE: usize = 1024;
/// Log-spaced probe frequencies evaluated per band (8 x 6 bands = 48 probes).
pub const SPECTRUM_PROBES_PER_BAND: usize = 8;
/// Maximum number of windows sampled across the signal.
pub const SPECTRUM_MAX_WINDOWS: usize = 12;

/// CrateLab's six production frequency bands, in display order.
pub const BAND_NAMES: [&str; 6] = [
    "sub_20_60Hz",
    "bass_60_250Hz",
    "lowMid_250_800Hz",
    "midVocal_800_2500Hz",
    "presence_2500_6000Hz",
    "air_6000_16000Hz",
];

/// Inclusive lower / exclusive upper edges for [`BAND_NAMES`].
pub const BAND_EDGES: [(f64, f64); 6] = [
    (20.0, 60.0),
    (60.0, 250.0),
    (250.0, 800.0),
    (800.0, 2500.0),
    (2500.0, 6000.0),
    (6000.0, 16000.000_001),
];

pub fn round_to(v: f64, digits: i32) -> f64 {
    let m = 10f64.powi(digits);
    let r = (v * m).round() / m;
    if r == 0.0 {
        0.0
    } else {
        r
    }
}

// ---------------------------------------------------------------------------
// True peak (4x oversampled)
// ---------------------------------------------------------------------------

/// Half-width of the interpolation kernel in original samples. Each fractional
/// phase uses lags `-(T-1)..=T`, i.e. 32 taps per phase.
const TP_HALF: usize = 16;
const TP_TAPS: usize = 2 * TP_HALF; // 32 taps per phase
const TP_PHASES: usize = 3; // fractional phases p = 1/4, 2/4, 3/4

fn sinc(x: f64) -> f64 {
    if x.abs() < 1e-12 {
        1.0
    } else {
        let a = PI * x;
        a.sin() / a
    }
}

/// Build the three interpolation phase filters.
///
/// For an output instant `t = m + p/4`, a band-limited signal is reconstructed
/// as `y(t) = sum_k x[m - k] * sinc(p/4 - k) * w(p/4 - k)` where `w` is a
/// 4-term Blackman-Harris window of half-width `TP_HALF` samples. The returned
/// filters are stored in natural convolution order: tap `j` multiplies
/// `x[start + j]` with `start = m - TP_HALF`, which corresponds to
/// `k = TP_HALF - j`.
pub fn true_peak_filters() -> [[f64; TP_TAPS]; TP_PHASES] {
    let mut filters = [[0.0f64; TP_TAPS]; TP_PHASES];
    let t = TP_HALF as f64;
    for (pi, phase) in [1.0f64, 2.0, 3.0].iter().enumerate() {
        for j in 0..TP_TAPS {
            // k runs from +(TP_HALF) down to -(TP_HALF - 1) as j increases.
            let k = TP_HALF as f64 - j as f64;
            let u = phase / 4.0 - k;
            let w = if u.abs() <= t {
                0.35875
                    + 0.48829 * (PI * u / t).cos()
                    + 0.14128 * (2.0 * PI * u / t).cos()
                    + 0.01168 * (3.0 * PI * u / t).cos()
            } else {
                0.0
            };
            filters[pi][j] = sinc(u) * w;
        }
    }
    filters
}

fn channel_to_contiguous(wav: &WavData, channel: usize) -> Vec<f32> {
    let ch = wav.channels as usize;
    let frames = wav.frames();
    let mut out = Vec::with_capacity(frames);
    for m in 0..frames {
        out.push(wav.samples[m * ch + channel]);
    }
    out
}

#[inline]
fn dot_taps(window: &[f32], filter: &[f32; TP_TAPS]) -> f32 {
    // Four independent accumulators give the CPU enough ILP to hide FMA latency.
    let mut a0 = 0.0f32;
    let mut a1 = 0.0f32;
    let mut a2 = 0.0f32;
    let mut a3 = 0.0f32;
    let mut j = 0usize;
    while j < TP_TAPS {
        a0 += window[j] * filter[j];
        a1 += window[j + 1] * filter[j + 1];
        a2 += window[j + 2] * filter[j + 2];
        a3 += window[j + 3] * filter[j + 3];
        j += 4;
    }
    (a0 + a1) + (a2 + a3)
}

/// True-peak scan for one contiguous channel.
///
/// Only output positions whose filter support contains a sample with
/// `|x| >= threshold` are evaluated. This is exact for finding anything above
/// the sample peak: `|y| <= L1(filter) * max|support|`, so a support whose
/// largest sample is below `peak / L1` cannot exceed `peak`.
fn channel_true_peak(
    data: &[f32],
    filters: &[[f32; TP_TAPS]; TP_PHASES],
    initial_max: f64,
    threshold: f64,
) -> f64 {
    let frames = data.len();
    let mut max_abs = initial_max;
    if frames == 0 {
        return max_abs;
    }

    if frames <= TP_HALF {
        // Too short for the interior fast path: zero padding outside the buffer.
        for phase_filter in filters.iter() {
            for m in 0..frames {
                let mut acc = 0.0f32;
                for (j, &coef) in phase_filter.iter().enumerate() {
                    let idx = m as isize + j as isize - TP_HALF as isize;
                    if idx >= 0 && (idx as usize) < frames {
                        acc += data[idx as usize] * coef;
                    }
                }
                let a = (acc as f64).abs();
                if a > max_abs {
                    max_abs = a;
                }
            }
        }
        return max_abs;
    }

    // Prefix count of "hot" samples gives O(1) "does this window matter?" tests.
    let mut prefix = vec![0u32; frames + 1];
    let mut running = 0u32;
    for (i, &s) in data.iter().enumerate() {
        if (s as f64).abs() >= threshold {
            running += 1;
        }
        prefix[i + 1] = running;
    }

    let hot_in_support = |m: usize| -> bool {
        let start = m.saturating_sub(TP_HALF);
        let end = (m + TP_HALF + 1).min(frames);
        prefix[end] > prefix[start]
    };

    // Leading edge frames with zero padding.
    for m in 0..TP_HALF.min(frames) {
        if !hot_in_support(m) {
            continue;
        }
        for phase_filter in filters.iter() {
            let mut acc = 0.0f32;
            for (j, &coef) in phase_filter.iter().enumerate() {
                let idx = m as isize + j as isize - TP_HALF as isize;
                if idx >= 0 && (idx as usize) < frames {
                    acc += data[idx as usize] * coef;
                }
            }
            let a = (acc as f64).abs();
            if a > max_abs {
                max_abs = a;
            }
        }
    }

    // Interior frames: every tap lands inside the buffer.
    for m in TP_HALF..=(frames - TP_HALF) {
        if !hot_in_support(m) {
            continue;
        }
        let start = m - TP_HALF;
        let window = &data[start..start + TP_TAPS];
        for phase_filter in filters.iter() {
            let a = (dot_taps(window, phase_filter) as f64).abs();
            if a > max_abs {
                max_abs = a;
            }
        }
    }

    // Trailing edge frames with zero padding.
    for m in ((frames - TP_HALF + 1).max(TP_HALF))..frames {
        if !hot_in_support(m) {
            continue;
        }
        for phase_filter in filters.iter() {
            let mut acc = 0.0f32;
            for (j, &coef) in phase_filter.iter().enumerate() {
                let idx = m as isize + j as isize - TP_HALF as isize;
                if idx >= 0 && (idx as usize) < frames {
                    acc += data[idx as usize] * coef;
                }
            }
            let a = (acc as f64).abs();
            if a > max_abs {
                max_abs = a;
            }
        }
    }
    max_abs
}

/// Estimate inter-sample true peak (linear, not dB) with 4x oversampling.
///
/// The signal is reconstructed at fractional phases 1/4, 2/4 and 3/4 with the
/// 32-tap-per-phase windowed-sinc filters from [`true_peak_filters`] and the
/// maximum absolute value over original samples and interpolated phases is
/// returned. Samples outside the signal are treated as silence.
///
/// Performance: the scan is exact (no approximation). Windows whose largest
/// sample cannot beat the sample peak are skipped via the filter L1 bound, and
/// multichannel files are scanned in parallel across channels.
pub fn true_peak_linear(wav: &WavData) -> f64 {
    let frames = wav.frames();
    if frames == 0 || wav.channels == 0 {
        return 0.0;
    }
    let filters64 = true_peak_filters();
    let filters32: [[f32; TP_TAPS]; TP_PHASES] = {
        let mut f = [[0.0f32; TP_TAPS]; TP_PHASES];
        for p in 0..TP_PHASES {
            for j in 0..TP_TAPS {
                f[p][j] = filters64[p][j] as f32;
            }
        }
        f
    };
    let l1_max = filters64
        .iter()
        .map(|f| f.iter().map(|c| c.abs()).sum::<f64>())
        .fold(0.0f64, f64::max);

    // Gather contiguous per-channel data and the sample peak.
    let mut channels_data: Vec<Vec<f32>> = Vec::with_capacity(wav.channels as usize);
    let mut peak = 0.0f64;
    for c in 0..wav.channels as usize {
        let data = channel_to_contiguous(wav, c);
        for &s in &data {
            let a = (s as f64).abs();
            if a > peak {
                peak = a;
            }
        }
        channels_data.push(data);
    }
    if peak <= 0.0 {
        return 0.0;
    }

    let threshold = (peak / l1_max) * 0.999;
    let mut max_abs = peak;

    if channels_data.len() > 1 && frames >= 2048 {
        let outcome = std::thread::scope(|scope| {
            let handles: Vec<_> = channels_data
                .iter()
                .map(|data| scope.spawn(move || channel_true_peak(data, &filters32, peak, threshold)))
                .collect();
            let mut best = peak;
            for handle in handles {
                match handle.join() {
                    Ok(v) => {
                        if v > best {
                            best = v;
                        }
                    }
                    Err(_) => return None,
                }
            }
            Some(best)
        });
        if let Some(best) = outcome {
            max_abs = best;
        } else {
            for data in &channels_data {
                let v = channel_true_peak(data, &filters32, peak, threshold);
                if v > max_abs {
                    max_abs = v;
                }
            }
        }
    } else {
        for data in &channels_data {
            let v = channel_true_peak(data, &filters32, peak, threshold);
            if v > max_abs {
                max_abs = v;
            }
        }
    }
    max_abs
}

// ---------------------------------------------------------------------------
// Loudness (ITU-R BS.1770 / EBU R128)
// ---------------------------------------------------------------------------

/// Compute integrated loudness in LUFS.
///
/// Mono uses the single channel; stereo and multichannel use the first two
/// channels (L/R) like CrateLab's Web Audio meters. Returns `-70.0` for
/// silence, sub-threshold material, or clips whose gated loudness is undefined.
pub fn integrated_lufs(wav: &WavData) -> f64 {
    let sr = wav.sample_rate;
    let frames = wav.frames();
    let ch = wav.channels as usize;
    let use_channels: u32 = if ch == 1 { 1 } else { 2 };
    let meter = match EbuR128::new(use_channels, sr, Mode::I) {
        Ok(m) => m,
        Err(_) => return -70.0,
    };
    let mut meter = meter;

    let mut buf: Vec<f32> = Vec::with_capacity(4096 * use_channels as usize);
    let feed_chunk = |meter: &mut EbuR128, buf: &mut Vec<f32>, start: usize, end: usize| {
        buf.clear();
        if use_channels == 1 {
            for m in start..end {
                buf.push(wav.samples[m * ch]);
            }
        } else {
            for m in start..end {
                let base = m * ch;
                buf.push(wav.samples[base]);
                buf.push(wav.samples[base + 1]);
            }
        }
        let _ = meter.add_frames_f32(buf);
    };

    for start in (0..frames).step_by(4096) {
        let end = (start + 4096).min(frames);
        feed_chunk(&mut meter, &mut buf, start, end);
    }

    // BS.1770 gating needs at least one 400 ms block. Short clips are padded
    // with silence so very short one-shots still produce a loudness figure.
    let min_frames = ((sr as usize) * 400 + 999) / 1000 + 1;
    if frames < min_frames {
        let pad = min_frames - frames;
        buf.clear();
        buf.resize(pad * use_channels as usize, 0.0);
        let _ = meter.add_frames_f32(&buf);
    }

    let loudness = meter.loudness_global().unwrap_or(f64::NEG_INFINITY);
    if !loudness.is_finite() || loudness < -70.0 {
        -70.0
    } else {
        round_to(loudness, 2)
    }
}

// ---------------------------------------------------------------------------
// Spectral profile (48 log-spaced probe frequencies, Hann-windowed DFT)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub struct SpectrumProfile {
    pub centroid_hz: f64,
    /// Percent of summed probe magnitude per band (same order as [`BAND_NAMES`]).
    pub bands_pct: [f64; 6],
    /// Number of 1024-point windows actually analysed.
    pub windows_used: usize,
}

/// Analyse the spectral centroid and six-band profile of a mono signal.
///
/// This mirrors CrateLab's JS analyzer so both backends report the same
/// numbers: six bands, each probed at 8 log-spaced frequencies placed at the
/// geometric midpoints of 8 equal-ratio sub-ranges (`min * (max/min)^((s+0.5)/8)`),
/// skipping probes at or above `0.48 * sampleRate`. Probe magnitudes are
/// evaluated with a Hann-windowed DFT over the even samples of up to 12
/// representative 1024-point windows spread across the signal. Linear
/// magnitudes are summed per band (percent of the in-band total) and the
/// centroid is the magnitude-weighted mean probe frequency.
///
/// Deviation from the JS analyzer: signals shorter than one 1024-sample window
/// are zero-padded to 1024 samples and analysed (the JS analyzer returns an
/// empty profile for buffers under 1024 samples).
pub fn spectrum_profile(mono: &[f32], sample_rate: u32) -> SpectrumProfile {
    let sr = sample_rate as f64;
    let len = mono.len();
    if len == 0 || sr <= 0.0 {
        return SpectrumProfile {
            centroid_hz: 0.0,
            bands_pct: [0.0; 6],
            windows_used: 0,
        };
    }

    let n = SPECTRUM_WINDOW_SIZE;
    let half_window = (n / 2) as f64;
    let hann: Vec<f64> = (0..n)
        .map(|i| 0.5 * (1.0 - (2.0 * PI * i as f64 / n as f64).cos()))
        .collect();

    // Probe frequencies: 8 log-spaced geometric midpoints per band.
    let mut probes: Vec<(f64, usize)> = Vec::with_capacity(6 * SPECTRUM_PROBES_PER_BAND);
    for (band, &(lo, hi)) in BAND_EDGES.iter().enumerate() {
        for s in 0..SPECTRUM_PROBES_PER_BAND {
            let ratio = (s as f64 + 0.5) / SPECTRUM_PROBES_PER_BAND as f64;
            let freq = lo * (hi / lo).powf(ratio);
            if freq < sr * 0.48 {
                probes.push((freq, band));
            }
        }
    }

    // Window schedule identical to the JS analyzer for signals >= 1024 samples.
    let window_count = (len / n).max(1).min(SPECTRUM_MAX_WINDOWS);
    let stride = if len >= n {
        ((len - n) / window_count).max(n)
    } else {
        n
    };
    let pad_short = len < n;

    let mut band_energy = [0.0f64; 6];
    let mut weighted_freq_sum = 0.0f64;
    let mut total_mag = 0.0f64;
    let mut windows_used = 0usize;

    for w in 0..window_count {
        let offset = if len >= n {
            (len - n).min(w * stride)
        } else {
            0
        };
        if !pad_short && offset + n > len {
            break;
        }
        windows_used += 1;

        for &(freq, band) in &probes {
            let omega = 2.0 * PI * freq / sr;
            let mut re = 0.0f64;
            let mut im = 0.0f64;
            // Step by 2 like the JS analyzer (keeps parity; probes are capped
            // at 0.48 * sampleRate, i.e. below the decimated Nyquist).
            let mut i = 0usize;
            while i < n {
                let sample = if offset + i < len { mono[offset + i] as f64 } else { 0.0 };
                let windowed = sample * hann[i];
                let angle = omega * i as f64;
                re += windowed * angle.cos();
                im -= windowed * angle.sin();
                i += 2;
            }
            let mag = re.hypot(im) / half_window;
            band_energy[band] += mag;
            weighted_freq_sum += freq * mag;
            total_mag += mag;
        }
    }

    let mut bands_pct = [0.0f64; 6];
    let total_band: f64 = band_energy.iter().sum();
    if total_band > 0.0 {
        for b in 0..6 {
            bands_pct[b] = round_to(band_energy[b] / total_band * 100.0, 1);
        }
    }
    let centroid_hz = if total_mag > 0.0 {
        round_to(weighted_freq_sum / total_mag, 0)
    } else {
        0.0
    };

    SpectrumProfile {
        centroid_hz,
        bands_pct,
        windows_used,
    }
}

// ---------------------------------------------------------------------------
// Pitch estimation (normalised autocorrelation + parabolic refinement)
// ---------------------------------------------------------------------------

const NOTE_NAMES: [&str; 12] = [
    "C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B",
];

/// Convert a frequency to the nearest scientific pitch name (`A4`, `C#3`, ...).
/// Mirrors the JS analyzer: only frequencies in 55..=2200 Hz are named.
pub fn freq_to_note_name(freq: f64) -> Option<String> {
    if !(55.0..=2200.0).contains(&freq) {
        return None;
    }
    let midi = (69.0 + 12.0 * (freq / 440.0).log2()).round() as i32;
    let note = NOTE_NAMES[midi.rem_euclid(12) as usize];
    let octave = midi.div_euclid(12) - 1;
    Some(format!("{note}{octave}"))
}

fn autocorr_score(samples: &[f32], lag: usize) -> f64 {
    let len = samples.len() - lag;
    let mut corr = 0.0f64;
    let mut norm_a = 0.0f64;
    let mut norm_b = 0.0f64;
    for i in 0..len {
        let a = samples[i] as f64;
        let b = samples[i + lag] as f64;
        corr += a * b;
        norm_a += a * a;
        norm_b += b * b;
    }
    let denom = (norm_a * norm_b).sqrt();
    if denom > 0.0 {
        corr / denom
    } else {
        0.0
    }
}

/// Estimate the fundamental frequency (Hz) of the first ~4096 mono samples.
///
/// The DC component is removed, then a normalised autocorrelation is computed
/// over lags covering 65..1200 Hz. The earliest local correlation peak that
/// reaches 90% of the global maximum is chosen (this avoids latching onto the
/// double-period subharmonic), must clear a 0.45 correlation floor, and is
/// refined with parabolic interpolation. Returns `None` for input shorter than
/// 512 samples or centred RMS below 0.015, matching the JS analyzer's gates.
pub fn estimate_pitch_hz(mono: &[f32], sample_rate: u32) -> Option<f64> {
    let max_samples = mono.len().min(4096);
    if max_samples < 512 || sample_rate == 0 {
        return None;
    }
    let window = &mono[..max_samples];
    let mean = window.iter().map(|&s| s as f64).sum::<f64>() / max_samples as f64;
    let centered: Vec<f32> = window.iter().map(|&s| (s as f64 - mean) as f32).collect();
    let mut sum_sq = 0.0f64;
    for &s in &centered {
        sum_sq += (s as f64) * (s as f64);
    }
    let rms = (sum_sq / max_samples as f64).sqrt();
    if rms < 0.015 {
        return None;
    }

    let sr = sample_rate as f64;
    let min_lag = ((sr / 1200.0).floor() as usize).max(1);
    let max_lag = ((sr / 65.0).floor() as usize).min(max_samples / 2);
    if max_lag <= min_lag + 1 {
        return None;
    }

    let mut scores = vec![0.0f64; max_lag];
    let mut best_lag = 0usize;
    let mut best_score = 0.0f64;
    for (lag, slot) in scores.iter_mut().enumerate().take(max_lag).skip(min_lag) {
        let score = autocorr_score(&centered, lag);
        *slot = score;
        if score > best_score {
            best_score = score;
            best_lag = lag;
        }
    }
    if best_lag == 0 || best_score < 0.45 {
        return None;
    }

    // Prefer the earliest strong local peak (fundamental period) over later
    // peaks at integer multiples of the period.
    let strong = (best_score * 0.9).max(0.45);
    let mut chosen_lag = best_lag;
    for lag in min_lag..(max_lag - 1) {
        let prev = if lag > min_lag { scores[lag - 1] } else { 0.0 };
        let cur = scores[lag];
        let next = scores[lag + 1];
        if cur >= strong && cur >= prev && cur >= next {
            chosen_lag = lag;
            break;
        }
    }
    let chosen_score = scores[chosen_lag];

    // Parabolic interpolation on the correlation peak for sub-sample lag
    // precision (keeps tuning within a few cents instead of snapping to bins).
    let mut refined_lag = chosen_lag as f64;
    if chosen_lag > min_lag && chosen_lag + 1 < max_lag {
        let s_prev = scores[chosen_lag - 1];
        let s_next = scores[chosen_lag + 1];
        let denom = s_prev - 2.0 * chosen_score + s_next;
        if denom.abs() > 1e-12 {
            let delta = 0.5 * (s_prev - s_next) / denom;
            if delta.abs() <= 0.5 {
                refined_lag = chosen_lag as f64 + delta;
            }
        }
    }
    Some(sr / refined_lag)
}

/// Extract a contiguous mono channel (channel 0) from interleaved WAV data.
pub fn channel_zero(wav: &WavData) -> Vec<f32> {
    channel_to_contiguous(wav, 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(freq: f64, amp: f64, sr: u32, frames: usize, phase: f64) -> Vec<f32> {
        (0..frames)
            .map(|i| {
                (amp * (2.0 * PI * freq * i as f64 / sr as f64 + phase).sin()) as f32
            })
            .collect()
    }

    #[test]
    fn true_peak_filters_are_normalised() {
        for (p, filter) in true_peak_filters().iter().enumerate() {
            let sum: f64 = filter.iter().sum();
            assert!(
                (sum - 1.0).abs() < 0.01,
                "phase {} DC gain {sum}",
                p + 1
            );
        }
    }

    #[test]
    fn true_peak_recovers_inter_sample_peak_at_quarter_rate() {
        // fs/4 sine shifted 45 degrees: samples land on +/-0.7071 while the
        // real waveform (and the 4x grid, which hits 0/90 degree points) peaks
        // at 1.0. Sample peak must be ~-3.01 dBFS, true peak ~0 dBTP.
        let sr = 48000;
        let frames = 4800;
        let data = sine(sr as f64 / 4.0, 1.0, sr, frames, PI / 4.0);
        let wav = WavData {
            sample_rate: sr,
            channels: 1,
            bits_per_sample: 32,
            format: crate::wav::SampleFormat::Float,
            samples: data.clone(),
            clipped_hits: 0,
        };
        let sample_peak = data.iter().fold(0.0f32, |m, &v| m.max(v.abs())) as f64;
        let sample_db = 20.0 * sample_peak.log10();
        assert!((sample_db + 3.01).abs() < 0.05, "sample peak {sample_db} dB");
        let tp = true_peak_linear(&wav);
        let tp_db = 20.0 * tp.log10();
        // Windowed-sinc interpolation has ~1% passband ripple, so allow
        // +/-0.15 dB here (meter-grade tolerance is typically +/-0.5 dB).
        assert!(tp_db.abs() < 0.15, "true peak {tp_db} dBTP (linear {tp})");
        assert!(tp > sample_peak);
    }

    #[test]
    fn true_peak_handles_short_and_silent_input() {
        let sr = 48000;
        for frames in [0usize, 1, 5, 12, 13, 30] {
            let samples = sine(1000.0, 0.5, sr, frames, 0.4);
            let wav = WavData {
                sample_rate: sr,
                channels: 1,
                bits_per_sample: 32,
                format: crate::wav::SampleFormat::Float,
                samples,
                clipped_hits: 0,
            };
            let tp = true_peak_linear(&wav);
            assert!(tp.is_finite());
            if frames == 0 {
                assert_eq!(tp, 0.0);
            } else {
                assert!(tp > 0.01 && tp < 1.5, "frames {frames} tp {tp}");
            }
        }
    }

    #[test]
    fn true_peak_of_high_frequency_sine_is_close_to_amplitude() {
        // 11.997 kHz (prime-ish, phases drift through all sample alignments).
        let sr = 48000;
        let frames = 48000;
        let freq = 11997.0;
        let data = sine(freq, 0.8, sr, frames, 0.3);
        let wav = WavData {
            sample_rate: sr,
            channels: 1,
            bits_per_sample: 32,
            format: crate::wav::SampleFormat::Float,
            samples: data,
            clipped_hits: 0,
        };
        let tp = true_peak_linear(&wav);
        let expected = 0.8f64;
        let err_db = 20.0 * (tp / expected).log10();
        assert!(
            err_db.abs() < 0.35,
            "true peak error {err_db} dB (tp {tp})"
        );
    }

    #[test]
    fn integrated_lufs_matches_ebu_calibration() {
        // EBU Tech 3341 seq-3341-1: stereo 1 kHz sine with -23 dBFS peak
        // amplitude (0.0708 FS) reads -23.0 LUFS once K-weighting (+0.71 dB at
        // 1 kHz) and the -0.691 LUFS offset are applied.
        let sr = 48000;
        let frames = sr as usize * 3;
        let amp = 10f64.powf(-23.0 / 20.0);
        let left = sine(1000.0, amp, sr, frames, 0.0);
        let mut samples = Vec::with_capacity(frames * 2);
        for &l in &left {
            samples.push(l);
            samples.push(l);
        }
        let wav = WavData {
            sample_rate: sr,
            channels: 2,
            bits_per_sample: 32,
            format: crate::wav::SampleFormat::Float,
            samples,
            clipped_hits: 0,
        };
        let lufs = integrated_lufs(&wav);
        assert!((lufs + 23.0).abs() < 0.15, "expected -23 LUFS, got {lufs}");
    }

    #[test]
    fn integrated_lufs_floors_silence_and_handles_short_clips() {
        let sr = 48000;
        let silent = WavData {
            sample_rate: sr,
            channels: 2,
            bits_per_sample: 16,
            format: crate::wav::SampleFormat::Pcm,
            samples: vec![0.0; 48000],
            clipped_hits: 0,
        };
        assert_eq!(integrated_lufs(&silent), -70.0);

        let empty = WavData {
            sample_rate: sr,
            channels: 1,
            bits_per_sample: 16,
            format: crate::wav::SampleFormat::Pcm,
            samples: vec![],
            clipped_hits: 0,
        };
        assert_eq!(integrated_lufs(&empty), -70.0);

        // 100 ms of a loud 1 kHz sine: shorter than one 400 ms gating block.
        let short = WavData {
            sample_rate: sr,
            channels: 1,
            bits_per_sample: 32,
            format: crate::wav::SampleFormat::Float,
            samples: sine(1000.0, 0.5, sr, 4800, 0.0),
            clipped_hits: 0,
        };
        let lufs = integrated_lufs(&short);
        assert!(lufs.is_finite() && lufs < 0.0 && lufs > -40.0, "short clip LUFS {lufs}");
    }

    #[test]
    fn spectrum_places_pure_tone_in_the_right_band() {
        // Probe-based profile mirrors the JS analyzer: 8 log-spaced probes per
        // band with a 1024-point Hann window, so neighbouring bands receive
        // some main-lobe leakage (e.g. 220 Hz shows up mostly in bass with a
        // little low-mid). Assert dominant band + centroid proximity.
        let sr = 48000;
        let frames = 48000;
        let low = sine(220.0, 0.8, sr, frames, 0.0);
        let p_low = spectrum_profile(&low, sr);
        assert!(p_low.bands_pct[1] > 70.0, "220 Hz should be mostly bass: {:?}", p_low.bands_pct);
        assert!(p_low.bands_pct[1] > p_low.bands_pct[2]);
        assert!(p_low.bands_pct[2] < 25.0);
        assert!((p_low.centroid_hz - 220.0).abs() < 15.0, "centroid {}", p_low.centroid_hz);
        assert_eq!(p_low.windows_used, 12);

        let high = sine(8000.0, 0.8, sr, frames, 0.0);
        let p_high = spectrum_profile(&high, sr);
        assert!(p_high.bands_pct[5] > 95.0, "8 kHz should be mostly air: {:?}", p_high.bands_pct);
        assert!((p_high.centroid_hz - 8000.0).abs() < 250.0, "centroid {}", p_high.centroid_hz);

        let mid = sine(1000.0, 0.8, sr, frames, 0.0);
        let p_mid = spectrum_profile(&mid, sr);
        assert!(p_mid.bands_pct[3] > 95.0, "1 kHz should be mostly midVocal: {:?}", p_mid.bands_pct);
        assert!((p_mid.centroid_hz - 1000.0).abs() < 60.0, "centroid {}", p_mid.centroid_hz);

        let sub = sine(40.0, 0.8, sr, frames, 0.0);
        let p_sub = spectrum_profile(&sub, sr);
        assert!(p_sub.bands_pct[0] > 70.0, "40 Hz should be mostly sub: {:?}", p_sub.bands_pct);
        assert!(p_sub.bands_pct[0] > p_sub.bands_pct[1]);
        assert!(p_sub.bands_pct[1] < 30.0, "40 Hz leakage into bass: {:?}", p_sub.bands_pct);
        assert!(p_sub.centroid_hz > 35.0 && p_sub.centroid_hz < 60.0, "centroid {}", p_sub.centroid_hz);
    }

    #[test]
    fn spectrum_handles_silence_and_short_input() {
        let p = spectrum_profile(&[], 48000);
        assert_eq!(p.centroid_hz, 0.0);
        assert_eq!(p.bands_pct, [0.0; 6]);
        assert_eq!(p.windows_used, 0);

        let p = spectrum_profile(&vec![0.0f32; 1000], 48000);
        assert_eq!(p.centroid_hz, 0.0);
        assert_eq!(p.windows_used, 1);
        assert_eq!(p.bands_pct, [0.0; 6]);

        // 100 samples of a 1 kHz tone is far shorter than the 4096-point FFT, so
        // the Hann-windowed burst spreads widely; it must still land in the
        // midrange and keep every band non-negative.
        let short = sine(1000.0, 0.5, 48000, 100, 0.0);
        let p = spectrum_profile(&short, 48000);
        assert!(p.centroid_hz > 500.0 && p.centroid_hz < 6000.0, "centroid {}", p.centroid_hz);
        assert!(p.bands_pct.iter().all(|&v| v >= 0.0));
    }

    #[test]
    fn spectrum_band_percentages_sum_to_100() {
        let sr = 44100;
        let frames = 30000;
        let mut mix = vec![0.0f32; frames];
        for (i, v) in mix.iter_mut().enumerate() {
            let t = i as f64 / sr as f64;
            *v = (0.3 * (2.0 * PI * 80.0 * t).sin()
                + 0.2 * (2.0 * PI * 500.0 * t).sin()
                + 0.1 * (2.0 * PI * 4000.0 * t).sin()) as f32;
        }
        let p = spectrum_profile(&mix, sr);
        let sum: f64 = p.bands_pct.iter().sum();
        assert!((sum - 100.0).abs() <= 0.25, "sum {sum} bands {:?}", p.bands_pct);
        assert!(p.bands_pct[1] > p.bands_pct[2] && p.bands_pct[2] > p.bands_pct[4], "{:?}", p.bands_pct);
    }

    #[test]
    fn pitch_of_pure_tones_maps_to_notes() {
        let sr = 48000;
        for (freq, expected) in [(220.0, "A3"), (440.0, "A4"), (261.63, "C4"), (880.0, "A5")] {
            let data = sine(freq, 0.5, sr, 8192, 0.2);
            let hz = estimate_pitch_hz(&data, sr).expect("pitch should be detected");
            let cents = 1200.0 * (hz / freq).log2();
            assert!(cents.abs() < 5.0, "{freq} Hz -> {hz} Hz ({cents} cents)");
            assert_eq!(freq_to_note_name(hz).as_deref(), Some(expected));
        }
    }

    #[test]
    fn pitch_rejects_silence_and_short_input() {
        assert_eq!(estimate_pitch_hz(&[], 48000), None);
        assert_eq!(estimate_pitch_hz(&vec![0.0f32; 4096], 48000), None);
        assert_eq!(estimate_pitch_hz(&vec![0.4f32; 100], 48000), None);
        // Constant DC has no periodic structure above threshold.
        assert_eq!(estimate_pitch_hz(&vec![0.5f32; 4096], 48000), None);
    }

    #[test]
    fn note_names_match_js_reference() {
        assert_eq!(freq_to_note_name(440.0).as_deref(), Some("A4"));
        assert_eq!(freq_to_note_name(466.16).as_deref(), Some("Bb4"));
        assert_eq!(freq_to_note_name(54.9), None);
        assert_eq!(freq_to_note_name(2300.0), None);
        assert_eq!(freq_to_note_name(440.0 * 2f64.powf(1.0 / 12.0)).as_deref(), Some("Bb4"));
    }

    #[test]
    fn rounding_helper_normalises_negative_zero() {
        let r = round_to(-0.0001, 1);
        assert_eq!(r, 0.0);
        assert!(r.is_sign_positive());
        assert_eq!(round_to(1.23456, 2), 1.23);
    }
}
