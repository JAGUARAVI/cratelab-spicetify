//! `cratelab-engine` command line interface.
//!
//! Commands:
//!   analyze <audio-file> [--json]
//!   peaks <audio-file> --buckets N [--json]
//!   validate-wav <audio-file> [--json]
//!   encode-wav <raw-f32le-file> --out <out.wav> --sample-rate N --channels N [--json]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use cratelab_engine::analyze::{analyze_wav, SpectralBandsPct, ENGINE_NAME, ENGINE_VERSION};
use cratelab_engine::dsp::round_to;
use cratelab_engine::peaks::peaks_report;
use cratelab_engine::wav::{encode_wav_pcm16, raw_f32le_to_samples, read_wav, MAX_CHANNELS};
use cratelab_engine::{EngineError, MAX_BUCKETS};
use serde::Serialize;

const VERSION: &str = env!("CARGO_PKG_VERSION");

const USAGE: &str = "\
cratelab-engine — CrateLab offline audio analysis & waveform-peaks sidecar

USAGE:
    cratelab-engine analyze <audio-file> [--json]
    cratelab-engine peaks <audio-file> --buckets <N> [--json]
    cratelab-engine validate-wav <audio-file> [--json]
    cratelab-engine encode-wav <raw-f32le-file> --out <out.wav> --sample-rate <Hz> --channels <N> [--json]
    cratelab-engine --help | --version

COMMANDS:
    analyze        Decode a WAV file and print loudness, peak, stereo, spectral
                   and pitch metrics. --json emits the machine-readable report.
    peaks          Compute N waveform peak buckets in 0..1 (max |sample| per bucket).
    validate-wav   Decode and validate a WAV file, printing its format metadata.
    encode-wav     Convert raw 32-bit float little-endian PCM into a 16-bit PCM WAV.

OPTIONS:
    --json               Emit compact JSON on stdout (instead of human text)
    --buckets <N>        Number of peak buckets, 1..=200000 (required for peaks)
    --out <file>         Output WAV path (required for encode-wav)
    --sample-rate <Hz>   Sample rate for encode-wav (required)
    --channels <N>       Channel count for encode-wav, 1..=32 (required)
    -h, --help           Print this help
    -V, --version        Print the version

EXIT CODES:
    0  success
    1  I/O or audio decoding error (missing file, corrupt/unsupported WAV)
    2  invalid command line usage
";

enum CliError {
    Usage(String),
    Engine(EngineError),
}

impl From<EngineError> for CliError {
    fn from(e: EngineError) -> Self {
        CliError::Engine(e)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ValidateReport {
    engine: &'static str,
    engine_version: &'static str,
    valid: bool,
    sample_rate: u32,
    channels: u16,
    bits_per_sample: u16,
    sample_format: &'static str,
    frame_count: usize,
    duration_sec: f64,
    clipped_samples: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EncodeReport {
    engine: &'static str,
    engine_version: &'static str,
    out: String,
    bytes: usize,
    frame_count: usize,
    sample_rate: u32,
    channels: u16,
    bits_per_sample: u16,
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(CliError::Usage(msg)) => {
            eprintln!("error: {msg}");
            eprintln!();
            eprintln!("Run 'cratelab-engine --help' for usage.");
            ExitCode::from(2)
        }
        Err(CliError::Engine(err)) => {
            eprintln!("error [{}]: {}", err.code, err.message);
            ExitCode::from(1)
        }
    }
}

struct ParsedArgs {
    positional: Vec<String>,
    json: bool,
    buckets: Option<usize>,
    out: Option<String>,
    sample_rate: Option<u32>,
    channels: Option<u16>,
    help: bool,
}

fn parse_args(args: &[String]) -> Result<ParsedArgs, CliError> {
    let mut parsed = ParsedArgs {
        positional: Vec::new(),
        json: false,
        buckets: None,
        out: None,
        sample_rate: None,
        channels: None,
        help: false,
    };
    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        match arg {
            "--json" => parsed.json = true,
            "-h" | "--help" => parsed.help = true,
            "--buckets" | "--out" | "--sample-rate" | "--channels" => {
                let value = args.get(i + 1).ok_or_else(|| {
                    CliError::Usage(format!("option '{arg}' requires a value"))
                })?;
                i += 1;
                let (name, inline) = (arg, value.as_str());
                apply_option(&mut parsed, name, inline)?;
            }
            _ if arg.starts_with("--buckets=")
                || arg.starts_with("--out=")
                || arg.starts_with("--sample-rate=")
                || arg.starts_with("--channels=") =>
            {
                let (name, value) = arg.split_once('=').unwrap();
                apply_option(&mut parsed, name, value)?;
            }
            _ if arg.starts_with('-') && arg != "-" => {
                return Err(CliError::Usage(format!("unknown option '{arg}'")));
            }
            _ => parsed.positional.push(arg.to_string()),
        }
        i += 1;
    }
    Ok(parsed)
}

fn apply_option(parsed: &mut ParsedArgs, name: &str, value: &str) -> Result<(), CliError> {
    match name {
        "--buckets" => {
            let n: usize = value
                .parse()
                .map_err(|_| CliError::Usage(format!("--buckets expects a positive integer, got '{value}'")))?;
            if n == 0 || n > MAX_BUCKETS {
                return Err(CliError::Usage(format!(
                    "--buckets must be between 1 and {MAX_BUCKETS}, got {n}"
                )));
            }
            parsed.buckets = Some(n);
        }
        "--out" => {
            if value.is_empty() {
                return Err(CliError::Usage("--out requires a non-empty path".into()));
            }
            parsed.out = Some(value.to_string());
        }
        "--sample-rate" => {
            let n: u32 = value
                .parse()
                .map_err(|_| CliError::Usage(format!("--sample-rate expects an integer, got '{value}'")))?;
            if n == 0 || n > 4_000_000 {
                return Err(CliError::Usage(format!("--sample-rate {n} is out of range")));
            }
            parsed.sample_rate = Some(n);
        }
        "--channels" => {
            let n: u16 = value
                .parse()
                .map_err(|_| CliError::Usage(format!("--channels expects an integer, got '{value}'")))?;
            if n == 0 || n > MAX_CHANNELS {
                return Err(CliError::Usage(format!(
                    "--channels must be between 1 and {MAX_CHANNELS}, got {n}"
                )));
            }
            parsed.channels = Some(n);
        }
        other => return Err(CliError::Usage(format!("unknown option '{other}'"))),
    }
    Ok(())
}

fn print_json<T: Serialize>(value: &T) -> Result<(), CliError> {
    let text = serde_json::to_string(value)
        .map_err(|e| CliError::Engine(EngineError::new("SERIALIZE_ERROR", e.to_string())))?;
    println!("{text}");
    Ok(())
}

fn run(args: Vec<String>) -> Result<(), CliError> {
    // Global help/version shortcuts before any subcommand.
    if args.is_empty() {
        return Err(CliError::Usage("missing command".into()));
    }
    match args[0].as_str() {
        "-h" | "--help" | "help" => {
            print!("{USAGE}");
            return Ok(());
        }
        "-V" | "--version" | "version" => {
            println!("{ENGINE_NAME} {VERSION}");
            return Ok(());
        }
        _ => {}
    }

    let command = args[0].as_str();
    let rest = &args[1..];
    let parsed = parse_args(rest)?;
    if parsed.help {
        print!("{USAGE}");
        return Ok(());
    }

    match command {
        "analyze" => {
            if parsed.buckets.is_some() || parsed.out.is_some() || parsed.sample_rate.is_some() || parsed.channels.is_some() {
                return Err(CliError::Usage("analyze only accepts <audio-file> and --json".into()));
            }
            let file = single_file(&parsed, "analyze")?;
            let wav = read_wav(&file)?;
            let report = analyze_wav(&wav);
            if parsed.json {
                print_json(&report)
            } else {
                print_analysis_text(&report);
                Ok(())
            }
        }
        "peaks" => {
            if parsed.out.is_some() || parsed.sample_rate.is_some() || parsed.channels.is_some() {
                return Err(CliError::Usage("peaks only accepts <audio-file>, --buckets <N> and --json".into()));
            }
            let file = single_file(&parsed, "peaks")?;
            let buckets = parsed.buckets.ok_or_else(|| {
                CliError::Usage("peaks requires --buckets <N>".into())
            })?;
            let wav = read_wav(&file)?;
            let report = peaks_report(&wav, buckets)?;
            if parsed.json {
                print_json(&report)
            } else {
                let values: Vec<String> = report.buckets.iter().map(|v| format!("{v:.4}")).collect();
                println!("{}", values.join(","));
                Ok(())
            }
        }
        "validate-wav" => {
            if parsed.buckets.is_some() || parsed.out.is_some() || parsed.sample_rate.is_some() || parsed.channels.is_some() {
                return Err(CliError::Usage("validate-wav only accepts <audio-file> and --json".into()));
            }
            let file = single_file(&parsed, "validate-wav")?;
            let wav = read_wav(&file)?;
            let report = ValidateReport {
                engine: ENGINE_NAME,
                engine_version: ENGINE_VERSION,
                valid: true,
                sample_rate: wav.sample_rate,
                channels: wav.channels,
                bits_per_sample: wav.bits_per_sample,
                sample_format: wav.format.as_str(),
                frame_count: wav.frames(),
                duration_sec: round_to(wav.duration_sec(), 3),
                clipped_samples: wav.clipped_hits,
            };
            if parsed.json {
                print_json(&report)
            } else {
                println!("valid WAV");
                println!("  sampleRate:    {} Hz", report.sample_rate);
                println!("  channels:      {}", report.channels);
                println!(
                    "  encoding:      {} {}-bit",
                    report.sample_format, report.bits_per_sample
                );
                println!("  frames:        {}", report.frame_count);
                println!("  durationSec:   {}", report.duration_sec);
                Ok(())
            }
        }
        "encode-wav" => {
            if parsed.buckets.is_some() {
                return Err(CliError::Usage("encode-wav does not accept --buckets".into()));
            }
            let file = single_file(&parsed, "encode-wav")?;
            let out_path = parsed
                .out
                .clone()
                .ok_or_else(|| CliError::Usage("encode-wav requires --out <out.wav>".into()))?;
            let sample_rate = parsed
                .sample_rate
                .ok_or_else(|| CliError::Usage("encode-wav requires --sample-rate <Hz>".into()))?;
            let channels = parsed
                .channels
                .ok_or_else(|| CliError::Usage("encode-wav requires --channels <N>".into()))?;
            let raw = fs::read(&file).map_err(|e| {
                CliError::Engine(EngineError::new(
                    "IO_ERROR",
                    format!("cannot read '{}': {e}", file.display()),
                ))
            })?;
            let samples = raw_f32le_to_samples(&raw, channels)?;
            let frames = samples.len() / channels as usize;
            let wav_bytes = encode_wav_pcm16(&samples, sample_rate, channels)?;
            write_output(Path::new(&out_path), &wav_bytes)?;
            let report = EncodeReport {
                engine: ENGINE_NAME,
                engine_version: ENGINE_VERSION,
                out: out_path,
                bytes: wav_bytes.len(),
                frame_count: frames,
                sample_rate,
                channels,
                bits_per_sample: 16,
            };
            if parsed.json {
                print_json(&report)
            } else {
                println!(
                    "wrote {} ({} bytes, {} frames, {} Hz, {} ch, 16-bit PCM)",
                    report.out, report.bytes, report.frame_count, report.sample_rate, report.channels
                );
                Ok(())
            }
        }
        other => Err(CliError::Usage(format!("unknown command '{other}'"))),
    }
}

fn single_file(parsed: &ParsedArgs, command: &str) -> Result<PathBuf, CliError> {
    match parsed.positional.as_slice() {
        [one] => Ok(PathBuf::from(one)),
        [] => Err(CliError::Usage(format!("{command} requires an <audio-file> path"))),
        _ => Err(CliError::Usage(format!(
            "{command} accepts exactly one input file (got {})",
            parsed.positional.len()
        ))),
    }
}

fn write_output(path: &Path, bytes: &[u8]) -> Result<(), CliError> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| {
                CliError::Engine(EngineError::new(
                    "IO_ERROR",
                    format!("cannot create '{}': {e}", parent.display()),
                ))
            })?;
        }
    }
    fs::write(path, bytes).map_err(|e| {
        CliError::Engine(EngineError::new(
            "IO_ERROR",
            format!("cannot write '{}': {e}", path.display()),
        ))
    })
}

fn print_analysis_text(report: &cratelab_engine::AnalysisReport) {
    let bands: &SpectralBandsPct = &report.spectral_bands_pct;
    println!("CrateLab analysis ({})", report.tonal_summary);
    println!("  file:            {} Hz, {} ch, {}-bit {}, {:.2} s", report.sample_rate, report.channels, report.bits_per_sample, report.sample_format, report.duration_sec);
    println!("  peakDbfs:        {:.2} dBFS (sample peak)", report.peak_dbfs);
    println!("  truePeakDb:      {:.2} dBTP", report.true_peak_db);
    println!("  rmsDbfs:         {:.2} dBFS", report.rms_dbfs);
    println!("  crestFactorDb:   {:.2} dB", report.crest_factor_db);
    println!("  integratedLufs:  {:.2} LUFS", report.integrated_lufs);
    println!("  clipping:        {} ({} samples, {:.4}%)", report.is_clipping, report.clipped_samples, report.clipping_pct);
    println!("  silent:          {}", report.is_silent);
    println!("  stereoWidthPct:  {:.1}%", report.stereo_width_pct);
    println!("  centroid:        {:.0} Hz", report.spectral_centroid_hz);
    println!(
        "  bands:           sub {:.1}% | bass {:.1}% | lowMid {:.1}% | midVocal {:.1}% | presence {:.1}% | air {:.1}%",
        bands.sub_20_60_hz,
        bands.bass_60_250_hz,
        bands.low_mid_250_800_hz,
        bands.mid_vocal_800_2500_hz,
        bands.presence_2500_6000_hz,
        bands.air_6000_16000_hz
    );
    match (&report.estimated_pitch, report.estimated_pitch_hz) {
        (Some(note), Some(hz)) => println!("  estimatedPitch:  {note} ({hz:.2} Hz)"),
        _ => println!("  estimatedPitch:  none"),
    }
    for note in &report.mix_notes {
        println!("  note:            {note}");
    }
}
