//! Dependency-free, tolerant WAV (RIFF/RF64) decoder.
//!
//! Supported encodings:
//!   * PCM integer: 8-bit unsigned, 16/24/32-bit signed little-endian
//!   * IEEE float: 32-bit and 64-bit little-endian
//!   * `WAVE_FORMAT_EXTENSIBLE` wrapping PCM or IEEE float
//!
//! The parser walks chunks in any order (extra `LIST`/`JUNK`/`bext` chunks are
//! skipped, odd-sized chunks are padded as required by RIFF), tolerates a data
//! chunk whose size field is truncated or set to the streaming placeholder
//! (`0` / `0xFFFFFFFF`), and rejects anything it cannot decode safely with an
//! `EngineError` instead of panicking.

use std::fs;
use std::path::Path;

use crate::EngineError;

/// Upper bound on channel count accepted by the decoder. CrateLab only needs
/// mono/stereo, but multichannel WAVs are decoded and analysed across channels.
pub const MAX_CHANNELS: u16 = 32;

const FORMAT_PCM: u16 = 0x0001;
const FORMAT_IEEE_FLOAT: u16 = 0x0003;
const FORMAT_EXTENSIBLE: u16 = 0xFFFE;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SampleFormat {
    Pcm,
    Float,
}

impl SampleFormat {
    pub fn as_str(self) -> &'static str {
        match self {
            SampleFormat::Pcm => "pcm",
            SampleFormat::Float => "float",
        }
    }
}

#[derive(Debug, Clone)]
pub struct WavData {
    pub sample_rate: u32,
    pub channels: u16,
    pub bits_per_sample: u16,
    pub format: SampleFormat,
    /// Interleaved `frames * channels` samples normalised to roughly `[-1, 1]`.
    /// Float input is preserved as-is (values may exceed 1.0); non-finite float
    /// samples are sanitised to 0.0.
    pub samples: Vec<f32>,
    /// Number of individual channel samples that hit the codec ceiling:
    /// integer PCM at its min/max code, or float samples with `|x| >= 1.0`.
    pub clipped_hits: usize,
}

impl WavData {
    pub fn frames(&self) -> usize {
        if self.channels == 0 {
            0
        } else {
            self.samples.len() / self.channels as usize
        }
    }

    pub fn duration_sec(&self) -> f64 {
        self.frames() as f64 / self.sample_rate as f64
    }
}

fn invalid(msg: impl Into<String>) -> EngineError {
    EngineError::new("INVALID_WAV", msg)
}

fn unsupported(msg: impl Into<String>) -> EngineError {
    EngineError::new("UNSUPPORTED_WAV", msg)
}

fn le_u16(b: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([b[off], b[off + 1]])
}

fn le_u32(b: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

fn le_u64(b: &[u8], off: usize) -> u64 {
    let mut a = [0u8; 8];
    a.copy_from_slice(&b[off..off + 8]);
    u64::from_le_bytes(a)
}

fn fourcc(b: &[u8], off: usize) -> &[u8] {
    &b[off..off + 4]
}

#[derive(Debug, Clone, Copy)]
struct FmtChunk {
    format: SampleFormat,
    channels: u16,
    sample_rate: u32,
    bits_per_sample: u16,
    bytes_per_sample: usize,
}

fn parse_fmt(chunk: &[u8]) -> Result<FmtChunk, EngineError> {
    if chunk.len() < 16 {
        return Err(invalid(format!(
            "fmt chunk is too short ({} bytes, need at least 16)",
            chunk.len()
        )));
    }

    let mut tag = le_u16(chunk, 0);
    let channels = le_u16(chunk, 2);
    let sample_rate = le_u32(chunk, 4);
    let bits_per_sample = le_u16(chunk, 14);

    if channels == 0 {
        return Err(invalid("WAV declares 0 channels"));
    }
    if channels > MAX_CHANNELS {
        return Err(unsupported(format!(
            "WAV declares {channels} channels (maximum supported is {MAX_CHANNELS})"
        )));
    }
    if sample_rate == 0 {
        return Err(invalid("WAV declares a sample rate of 0 Hz"));
    }
    if sample_rate > 4_000_000 {
        return Err(unsupported(format!(
            "WAV sample rate {sample_rate} Hz is outside the supported range"
        )));
    }

    if tag == FORMAT_EXTENSIBLE {
        if chunk.len() < 40 {
            return Err(invalid(format!(
                "WAVE_FORMAT_EXTENSIBLE fmt chunk is too short ({} bytes, need 40)",
                chunk.len()
            )));
        }
        // cbSize at 16..18, wValidBitsPerSample at 18..20, dwChannelMask at
        // 20..24, SubFormat GUID at 24..40. The first two bytes of the GUID are
        // the actual format tag; the remaining 14 bytes are the fixed
        // KSDATAFORMAT_SUBTYPE base GUID.
        let sub_tag = le_u16(chunk, 24);
        let guid_tail = &chunk[26..40];
        // KSDATAFORMAT_SUBTYPE_* base GUID {xxxxxxxx-0000-0010-8000-00AA00389B71}
        // in little-endian memory order after the leading 2-byte format tag.
        const BASE_TAIL: [u8; 14] = [
            0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71,
        ];
        if guid_tail != BASE_TAIL {
            return Err(unsupported(
                "WAVE_FORMAT_EXTENSIBLE with an unrecognised SubFormat GUID",
            ));
        }
        tag = sub_tag;
    }

    let (format, bytes_per_sample) = match (tag, bits_per_sample) {
        (FORMAT_PCM, 8) => (SampleFormat::Pcm, 1usize),
        (FORMAT_PCM, 16) => (SampleFormat::Pcm, 2),
        (FORMAT_PCM, 24) => (SampleFormat::Pcm, 3),
        (FORMAT_PCM, 32) => (SampleFormat::Pcm, 4),
        (FORMAT_IEEE_FLOAT, 32) => (SampleFormat::Float, 4),
        (FORMAT_IEEE_FLOAT, 64) => (SampleFormat::Float, 8),
        (FORMAT_PCM, other) => {
            return Err(unsupported(format!(
                "unsupported PCM bit depth {other} (supported: 8, 16, 24, 32)"
            )))
        }
        (FORMAT_IEEE_FLOAT, other) => {
            return Err(unsupported(format!(
                "unsupported IEEE float bit depth {other} (supported: 32, 64)"
            )))
        }
        (other, _) => {
            return Err(unsupported(format!(
                "unsupported WAV format tag 0x{other:04X} (only PCM and IEEE float are supported)"
            )))
        }
    };

    Ok(FmtChunk {
        format,
        channels,
        sample_rate,
        bits_per_sample,
        bytes_per_sample,
    })
}

/// Decode WAV bytes into interleaved `f32` samples.
pub fn parse_wav(bytes: &[u8]) -> Result<WavData, EngineError> {
    if bytes.len() < 12 {
        return Err(invalid(format!(
            "file is too small to be a WAV ({} bytes)",
            bytes.len()
        )));
    }

    let riff = fourcc(bytes, 0);
    let wave = fourcc(bytes, 8);
    let is_rf64 = riff == b"RF64";
    if !(riff == b"RIFF" || is_rf64) || wave != b"WAVE" {
        return Err(invalid(
            "not a RIFF/WAVE file (missing RIFF/RF64 + WAVE header)",
        ));
    }

    let mut fmt: Option<FmtChunk> = None;
    let mut data_range: Option<(usize, usize)> = None;
    let mut ds64_data_size: Option<u64> = None;

    // Chunks must at least expose an 8-byte header.
    let mut pos: usize = 12;
    while pos + 8 <= bytes.len() {
        let id = fourcc(bytes, pos);
        let size32 = le_u32(bytes, pos + 4);
        let body_start = pos + 8;
        let remaining = bytes.len() - body_start;

        if id == b"data" {
            let mut size = size32 as usize;
            let streaming_placeholder = size32 == 0xFFFF_FFFF;
            if is_rf64 && streaming_placeholder {
                if let Some(ds) = ds64_data_size {
                    size = usize::try_from(ds).unwrap_or(usize::MAX);
                }
            }
            // Tolerate truncated files, streaming placeholders (0xFFFFFFFF) and
            // writers that leave data size at 0 for "rest of file".
            let unbounded = streaming_placeholder || (size32 == 0 && remaining > 0);
            let len = if unbounded || size > remaining {
                remaining
            } else {
                size
            };
            data_range = Some((body_start, len));
            // The data chunk conventionally runs to EOF; stop scanning so a
            // huge declared size can never overflow the cursor arithmetic.
            break;
        }

        let body_len = size32 as usize;
        let truncated = body_len > remaining;
        let effective = if truncated { remaining } else { body_len };

        match id {
            b"fmt " => {
                fmt = Some(parse_fmt(&bytes[body_start..body_start + effective])?);
            }
            b"ds64" => {
                if effective >= 16 {
                    ds64_data_size = Some(le_u64(bytes, body_start + 8));
                }
            }
            _ => {}
        }

        if truncated {
            // Truncated non-data chunk: nothing reliable follows.
            break;
        }

        // Chunks are word-aligned: odd payloads carry one pad byte.
        let pad = body_len & 1;
        let next = match body_start.checked_add(body_len).and_then(|v| v.checked_add(pad)) {
            Some(v) if v > pos => v,
            _ => break,
        };
        pos = next;
    }

    let fmt = fmt.ok_or_else(|| invalid("WAV is missing a fmt chunk"))?;
    let (data_start, data_len) = data_range.ok_or_else(|| invalid("WAV is missing a data chunk"))?;

    let frame_bytes = fmt.bytes_per_sample * fmt.channels as usize;
    if frame_bytes == 0 {
        return Err(invalid("WAV frame size is zero"));
    }
    let frames = data_len / frame_bytes;
    let total_samples = frames * fmt.channels as usize;

    let data = &bytes[data_start..data_start + data_len];
    let mut samples: Vec<f32> = Vec::with_capacity(total_samples);
    let mut clipped_hits: usize = 0;

    match (fmt.format, fmt.bits_per_sample) {
        (SampleFormat::Pcm, 8) => {
            for &b in &data[..total_samples] {
                if b == 0 || b == 255 {
                    clipped_hits += 1;
                }
                samples.push((b as f32 - 128.0) / 128.0);
            }
        }
        (SampleFormat::Pcm, 16) => {
            for chunk in data[..total_samples * 2].chunks_exact(2) {
                let v = i16::from_le_bytes([chunk[0], chunk[1]]);
                if v == i16::MIN || v == i16::MAX {
                    clipped_hits += 1;
                }
                samples.push(v as f32 / 32768.0);
            }
        }
        (SampleFormat::Pcm, 24) => {
            for chunk in data[..total_samples * 3].chunks_exact(3) {
                let raw = (chunk[0] as i32) | ((chunk[1] as i32) << 8) | ((chunk[2] as i32) << 16);
                let v = if raw & 0x0080_0000 != 0 {
                    raw | !0x00FF_FFFF
                } else {
                    raw
                };
                if v == 0x007F_FFFF || v == -0x0080_0000 {
                    clipped_hits += 1;
                }
                samples.push(v as f32 / 8_388_608.0);
            }
        }
        (SampleFormat::Pcm, 32) => {
            for chunk in data[..total_samples * 4].chunks_exact(4) {
                let v = i32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
                if v == i32::MIN || v == i32::MAX {
                    clipped_hits += 1;
                }
                samples.push((v as f64 / 2_147_483_648.0) as f32);
            }
        }
        (SampleFormat::Float, 32) => {
            for chunk in data[..total_samples * 4].chunks_exact(4) {
                let v = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
                if !v.is_finite() {
                    samples.push(0.0);
                    continue;
                }
                if v.abs() >= 1.0 {
                    clipped_hits += 1;
                }
                samples.push(v);
            }
        }
        (SampleFormat::Float, 64) => {
            for chunk in data[..total_samples * 8].chunks_exact(8) {
                let mut a = [0u8; 8];
                a.copy_from_slice(chunk);
                let v = f64::from_le_bytes(a);
                if !v.is_finite() {
                    samples.push(0.0);
                    continue;
                }
                if v.abs() >= 1.0 {
                    clipped_hits += 1;
                }
                samples.push(v as f32);
            }
        }
        _ => return Err(unsupported("unsupported WAV sample encoding")),
    }

    debug_assert_eq!(samples.len(), total_samples);

    Ok(WavData {
        sample_rate: fmt.sample_rate,
        channels: fmt.channels,
        bits_per_sample: fmt.bits_per_sample,
        format: fmt.format,
        samples,
        clipped_hits,
    })
}

/// Read and decode a WAV file from disk.
pub fn read_wav(path: &Path) -> Result<WavData, EngineError> {
    let meta = fs::metadata(path).map_err(|e| {
        EngineError::new(
            "IO_ERROR",
            format!("cannot access '{}': {e}", path.display()),
        )
    })?;
    if meta.is_dir() {
        return Err(EngineError::new(
            "IO_ERROR",
            format!("'{}' is a directory, not a WAV file", path.display()),
        ));
    }
    let bytes = fs::read(path).map_err(|e| {
        EngineError::new(
            "IO_ERROR",
            format!("cannot read '{}': {e}", path.display()),
        )
    })?;
    parse_wav(&bytes)
}

/// Encode interleaved `f32` samples as a 16-bit PCM WAV file.
///
/// Samples are clamped to `[-1, 1]` and rounded to the nearest 16-bit code
/// (`x * 32767`), which is the conventional conversion used by CrateLab's JS
/// WAV encoder. Non-finite samples become silence.
pub fn encode_wav_pcm16(
    samples: &[f32],
    sample_rate: u32,
    channels: u16,
) -> Result<Vec<u8>, EngineError> {
    if channels == 0 || channels > MAX_CHANNELS {
        return Err(EngineError::new(
            "INVALID_ARGS",
            format!("channels must be between 1 and {MAX_CHANNELS}"),
        ));
    }
    if sample_rate == 0 || sample_rate > 4_000_000 {
        return Err(EngineError::new(
            "INVALID_ARGS",
            format!("sample rate {sample_rate} Hz is out of range"),
        ));
    }
    let frames = samples.len() / channels as usize;
    let sample_count = frames * channels as usize;
    let data_size = sample_count * 2;
    let riff_size = 36usize
        .checked_add(data_size)
        .ok_or_else(|| EngineError::new("ENCODE_ERROR", "encoded WAV is too large for RIFF"))?;
    if riff_size > u32::MAX as usize {
        return Err(EngineError::new(
            "ENCODE_ERROR",
            "encoded WAV exceeds the 4 GiB RIFF limit",
        ));
    }

    let mut out = Vec::with_capacity(44 + data_size);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(riff_size as u32).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&FORMAT_PCM.to_le_bytes());
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    let byte_rate = sample_rate * channels as u32 * 2;
    out.extend_from_slice(&byte_rate.to_le_bytes());
    let block_align = channels * 2;
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(data_size as u32).to_le_bytes());

    for &s in &samples[..sample_count] {
        let v = if s.is_finite() { s.clamp(-1.0, 1.0) } else { 0.0 };
        let q = (v * 32767.0).round() as i16;
        out.extend_from_slice(&q.to_le_bytes());
    }
    Ok(out)
}

/// Decode raw little-endian `f32` PCM bytes (as produced by `OfflineAudioContext`
/// / Web Audio render dumps) into `WavData`-compatible samples.
pub fn raw_f32le_to_samples(bytes: &[u8], channels: u16) -> Result<Vec<f32>, EngineError> {
    if channels == 0 {
        return Err(EngineError::new("INVALID_ARGS", "channels must be >= 1"));
    }
    if bytes.is_empty() {
        return Err(EngineError::new("INVALID_WAV", "raw PCM input is empty"));
    }
    if bytes.len() % 4 != 0 {
        return Err(EngineError::new(
            "INVALID_WAV",
            format!(
                "raw f32le PCM byte length {} is not a multiple of 4",
                bytes.len()
            ),
        ));
    }
    let total = bytes.len() / 4;
    if total % channels as usize != 0 {
        return Err(EngineError::new(
            "INVALID_WAV",
            format!(
                "raw f32le PCM has {total} samples, not divisible by {channels} channels"
            ),
        ));
    }
    let mut out = Vec::with_capacity(total);
    for chunk in bytes.chunks_exact(4) {
        let v = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        out.push(if v.is_finite() { v } else { 0.0 });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_wav(tag: u16, channels: u16, rate: u32, bits: u16, payload: &[u8]) -> Vec<u8> {
        let bps = bits / 8 * channels;
        let mut v = Vec::new();
        v.extend_from_slice(b"RIFF");
        v.extend_from_slice(&(36 + payload.len() as u32).to_le_bytes());
        v.extend_from_slice(b"WAVE");
        v.extend_from_slice(b"fmt ");
        v.extend_from_slice(&16u32.to_le_bytes());
        v.extend_from_slice(&tag.to_le_bytes());
        v.extend_from_slice(&channels.to_le_bytes());
        v.extend_from_slice(&rate.to_le_bytes());
        v.extend_from_slice(&(rate * bps as u32).to_le_bytes());
        v.extend_from_slice(&bps.to_le_bytes());
        v.extend_from_slice(&bits.to_le_bytes());
        v.extend_from_slice(b"data");
        v.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        v.extend_from_slice(payload);
        v
    }

    #[test]
    fn parses_16bit_stereo() {
        let mut payload = Vec::new();
        for &(l, r) in &[(0i16, 0i16), (16384, -16384), (32767, -32768)] {
            payload.extend_from_slice(&l.to_le_bytes());
            payload.extend_from_slice(&r.to_le_bytes());
        }
        let wav = build_wav(1, 2, 48000, 16, &payload);
        let d = parse_wav(&wav).unwrap();
        assert_eq!(d.sample_rate, 48000);
        assert_eq!(d.channels, 2);
        assert_eq!(d.frames(), 3);
        assert_eq!(d.format, SampleFormat::Pcm);
        assert!((d.samples[0]).abs() < 1e-9);
        assert!((d.samples[2] - 0.5).abs() < 1e-6);
        assert!((d.samples[3] + 0.5).abs() < 1e-6);
        assert!(d.samples[4] > 0.9999);
        assert!((d.samples[5] + 1.0).abs() < 1e-7);
        // 32767 and -32768 each count as hitting the codec ceiling.
        assert_eq!(d.clipped_hits, 2);
    }

    #[test]
    fn parses_24bit_pcm_with_sign_extension() {
        let mut payload = Vec::new();
        // 0x7FFFFF = +max, 0x800000 = -1.0, 0x400000 = +0.5, 0x000000 = 0
        for v in [0x7FFFFFi32, -0x800000, 0x400000, 0] {
            let b = v.to_le_bytes();
            payload.extend_from_slice(&b[..3]);
        }
        let wav = build_wav(1, 1, 44100, 24, &payload);
        let d = parse_wav(&wav).unwrap();
        assert_eq!(d.frames(), 4);
        assert!(d.samples[0] > 0.9999);
        assert!((d.samples[1] + 1.0).abs() < 1e-7);
        assert!((d.samples[2] - 0.5).abs() < 1e-6);
        assert_eq!(d.samples[3], 0.0);
        assert_eq!(d.clipped_hits, 2);
    }

    #[test]
    fn parses_32bit_int_pcm() {
        let mut payload = Vec::new();
        for v in [i32::MAX, i32::MIN, 0, 1 << 29] {
            payload.extend_from_slice(&v.to_le_bytes());
        }
        let wav = build_wav(1, 1, 96000, 32, &payload);
        let d = parse_wav(&wav).unwrap();
        assert_eq!(d.frames(), 4);
        assert!((d.samples[0] - 1.0).abs() < 1e-6);
        assert!((d.samples[1] + 1.0).abs() < 1e-7);
        assert!((d.samples[3] - 0.25).abs() < 1e-6);
        assert_eq!(d.clipped_hits, 2);
    }

    #[test]
    fn parses_32bit_float_pcm_and_sanitises_nan() {
        let mut payload = Vec::new();
        for v in [0.5f32, -1.25, f32::NAN, f32::INFINITY, 1.0] {
            payload.extend_from_slice(&v.to_le_bytes());
        }
        let wav = build_wav(3, 1, 48000, 32, &payload);
        let d = parse_wav(&wav).unwrap();
        assert_eq!(d.format, SampleFormat::Float);
        assert_eq!(d.frames(), 5);
        assert_eq!(d.samples, vec![0.5, -1.25, 0.0, 0.0, 1.0]);
        // -1.25 and 1.0 are at/over full scale; NaN/Inf were sanitised, not counted.
        assert_eq!(d.clipped_hits, 2);
    }

    #[test]
    fn parses_8bit_and_64bit_float() {
        let wav8 = build_wav(1, 1, 8000, 8, &[0, 128, 255, 64]);
        let d8 = parse_wav(&wav8).unwrap();
        assert_eq!(d8.samples[0], -1.0);
        assert_eq!(d8.samples[1], 0.0);
        assert!((d8.samples[2] - 127.0 / 128.0).abs() < 1e-6);
        assert_eq!(d8.clipped_hits, 2);

        let mut payload = Vec::new();
        for v in [0.25f64, -0.75] {
            payload.extend_from_slice(&v.to_le_bytes());
        }
        let wav64 = build_wav(3, 1, 48000, 64, &payload);
        let d64 = parse_wav(&wav64).unwrap();
        assert_eq!(d64.samples, vec![0.25, -0.75]);
    }

    #[test]
    fn skips_extra_chunks_and_handles_odd_padding() {
        // JUNK chunk of odd size 3 (padded to 4), then LIST, then fmt, then data.
        let payload = [0i16, 1000, -1000];
        let mut pcm = Vec::new();
        for v in payload {
            pcm.extend_from_slice(&v.to_le_bytes());
        }
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&0u32.to_le_bytes()); // patched later
        wav.extend_from_slice(b"WAVE");
        wav.extend_from_slice(b"JUNK");
        wav.extend_from_slice(&3u32.to_le_bytes());
        wav.extend_from_slice(b"abc");
        wav.push(0); // pad byte
        wav.extend_from_slice(b"LIST");
        wav.extend_from_slice(&4u32.to_le_bytes());
        wav.extend_from_slice(b"INFO");
        wav.extend_from_slice(b"fmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&22050u32.to_le_bytes());
        wav.extend_from_slice(&44100u32.to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&(pcm.len() as u32).to_le_bytes());
        wav.extend_from_slice(&pcm);
        let total = (wav.len() - 8) as u32;
        wav[4..8].copy_from_slice(&total.to_le_bytes());

        let d = parse_wav(&wav).unwrap();
        assert_eq!(d.sample_rate, 22050);
        assert_eq!(d.channels, 1);
        assert_eq!(d.frames(), 3);
        assert!((d.samples[1] - 1000.0 / 32768.0).abs() < 1e-6);
        assert!((d.samples[2] + 1000.0 / 32768.0).abs() < 1e-6);
    }

    #[test]
    fn parses_wave_format_extensible() {
        let payload: [i16; 4] = [16384, -16384, 8192, -8192];
        let mut bytes = Vec::new();
        for v in payload {
            bytes.extend_from_slice(&v.to_le_bytes());
        }
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&0u32.to_le_bytes());
        wav.extend_from_slice(b"WAVE");
        wav.extend_from_slice(b"fmt ");
        wav.extend_from_slice(&40u32.to_le_bytes());
        wav.extend_from_slice(&0xFFFEu16.to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&48000u32.to_le_bytes());
        wav.extend_from_slice(&(48000u32 * 4).to_le_bytes());
        wav.extend_from_slice(&4u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(&22u16.to_le_bytes()); // cbSize
        wav.extend_from_slice(&16u16.to_le_bytes()); // valid bits
        wav.extend_from_slice(&3u32.to_le_bytes()); // channel mask
        wav.extend_from_slice(&1u16.to_le_bytes()); // subformat PCM
        wav.extend_from_slice(&[
            0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71,
        ]);
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        wav.extend_from_slice(&bytes);
        let total = (wav.len() - 8) as u32;
        wav[4..8].copy_from_slice(&total.to_le_bytes());

        let d = parse_wav(&wav).unwrap();
        assert_eq!(d.channels, 2);
        assert_eq!(d.frames(), 2);
        assert!((d.samples[0] - 0.5).abs() < 1e-6);
        assert!((d.samples[1] + 0.5).abs() < 1e-6);
    }

    #[test]
    fn tolerates_truncated_data_chunk_and_partial_frame() {
        let payload: [i16; 5] = [1000, 2000, 3000, 4000, 5000];
        let mut pcm = Vec::new();
        for v in payload {
            pcm.extend_from_slice(&v.to_le_bytes());
        }
        // stereo 16-bit: 5 samples = 2 full frames + 1 dangling sample
        let mut wav = build_wav(1, 2, 48000, 16, &pcm);
        // Truncate the final dangling sample from the file as well.
        wav.truncate(wav.len() - 2);
        let d = parse_wav(&wav).unwrap();
        assert_eq!(d.frames(), 2);
        assert_eq!(d.samples.len(), 4);
    }

    #[test]
    fn streaming_placeholder_data_size_reads_to_eof() {
        let pcm: [i16; 4] = [100, 200, 300, 400];
        let mut payload = Vec::new();
        for v in pcm {
            payload.extend_from_slice(&v.to_le_bytes());
        }
        let mut wav = build_wav(1, 1, 48000, 16, &payload);
        let n = wav.len();
        wav[n - payload.len() - 4..n - payload.len()].copy_from_slice(&0xFFFF_FFFFu32.to_le_bytes());
        let d = parse_wav(&wav).unwrap();
        assert_eq!(d.frames(), 4);
    }

    #[test]
    fn rejects_malformed_inputs_without_panicking() {
        assert_eq!(parse_wav(&[]).unwrap_err().code, "INVALID_WAV");
        assert_eq!(parse_wav(b"RIFF").unwrap_err().code, "INVALID_WAV");
        assert_eq!(parse_wav(b"not a wav file at all").unwrap_err().code, "INVALID_WAV");

        // RIFF/WAVE but no chunks
        let mut head = Vec::new();
        head.extend_from_slice(b"RIFF");
        head.extend_from_slice(&4u32.to_le_bytes());
        head.extend_from_slice(b"WAVE");
        assert_eq!(parse_wav(&head).unwrap_err().code, "INVALID_WAV");

        // Missing data chunk
        let no_data = build_wav(1, 1, 48000, 16, &[]);
        let fmt_only = &no_data[..36];
        assert!(parse_wav(fmt_only).is_err());

        // Missing fmt chunk
        let mut data_only = Vec::new();
        data_only.extend_from_slice(b"RIFF");
        data_only.extend_from_slice(&16u32.to_le_bytes());
        data_only.extend_from_slice(b"WAVE");
        data_only.extend_from_slice(b"data");
        data_only.extend_from_slice(&4u32.to_le_bytes());
        data_only.extend_from_slice(&[0, 0, 0, 0]);
        assert!(parse_wav(&data_only).is_err());

        // Zero channels
        let zero_ch = build_wav(1, 0, 48000, 16, &[]);
        assert_eq!(parse_wav(&zero_ch).unwrap_err().code, "INVALID_WAV");

        // Unsupported codec tag (ADPCM = 2)
        let adpcm = build_wav(2, 1, 48000, 16, &[0, 0, 0, 0]);
        assert_eq!(parse_wav(&adpcm).unwrap_err().code, "UNSUPPORTED_WAV");

        // Unsupported bit depth
        let bad_bits = build_wav(1, 1, 48000, 12, &[0, 0]);
        assert_eq!(parse_wav(&bad_bits).unwrap_err().code, "UNSUPPORTED_WAV");

        // Truncating a valid WAV at every byte offset must never panic.
        let valid = build_wav(1, 2, 48000, 16, &[1, 2, 3, 4, 5, 6, 7, 8]);
        for cut in 0..valid.len() {
            let _ = parse_wav(&valid[..cut]);
        }
        // Corrupting chunk-size fields to huge values must not panic either.
        for off in 16..valid.len().saturating_sub(4) {
            let mut f = valid.clone();
            f[off..off + 4].copy_from_slice(&0xFFFF_FFFFu32.to_le_bytes());
            let _ = parse_wav(&f);
        }
    }

    #[test]
    fn empty_data_chunk_is_valid_and_silent() {
        let wav = build_wav(1, 2, 48000, 16, &[]);
        let d = parse_wav(&wav).unwrap();
        assert_eq!(d.frames(), 0);
        assert_eq!(d.duration_sec(), 0.0);
    }

    #[test]
    fn encodes_pcm16_wav_that_round_trips() {
        let src = [0.0f32, 0.5, -0.5, 1.0, -1.0, 2.0, -2.0, 0.25];
        let wav = encode_wav_pcm16(&src, 44100, 2).unwrap();
        let d = parse_wav(&wav).unwrap();
        assert_eq!(d.sample_rate, 44100);
        assert_eq!(d.channels, 2);
        assert_eq!(d.frames(), 4);
        assert!((d.samples[1] - 0.5).abs() < 1e-4);
        assert!((d.samples[2] + 0.5).abs() < 1e-4);
        assert!((d.samples[3] - 1.0).abs() < 1e-4);
        assert!((d.samples[4] + 1.0).abs() < 1e-4);
        assert!((d.samples[5] - 1.0).abs() < 1e-4);
        assert!((d.samples[6] + 1.0).abs() < 1e-4);
        assert_eq!(encode_wav_pcm16(&src, 44100, 0).unwrap_err().code, "INVALID_ARGS");
    }

    #[test]
    fn raw_f32le_validation() {
        let mut bytes = Vec::new();
        for v in [0.25f32, -0.5, 0.75, 0.125] {
            bytes.extend_from_slice(&v.to_le_bytes());
        }
        let s = raw_f32le_to_samples(&bytes, 2).unwrap();
        assert_eq!(s, vec![0.25, -0.5, 0.75, 0.125]);
        assert!(raw_f32le_to_samples(&bytes, 3).is_err());
        assert!(raw_f32le_to_samples(&bytes[..7], 1).is_err());
        assert!(raw_f32le_to_samples(&[], 1).is_err());
    }

    #[test]
    fn read_wav_reports_io_errors() {
        let missing = read_wav(Path::new("/definitely/not/here/cratelab.wav")).unwrap_err();
        assert_eq!(missing.code, "IO_ERROR");
    }
}
