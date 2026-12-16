# CrateLab Rust Audio Engine (offline sidecar)

`cratelab-engine` is an optional native sidecar that handles CPU-heavy **offline**
audio work for CrateLab: acoustic analysis and waveform peak extraction. It is
not a replacement for the live Web Audio graph.

- Crate: `rust/cratelab-engine/` (binary + library, Rust 2021, version `0.1.0`)
- Built binary: `dist/cratelab/server/cratelab-engine` (installed next to the hub)
- Hub endpoints: `POST /engine/analyze`, `POST /engine/peaks`, `GET /engine/status`
- Browser client: `src/engine/rustEngineClient.ts`
- Build script: `scripts/build-rust.mjs`
- Benchmark/parity script: `scripts/bench-rust-engine.mjs`
- Integration test: `tests/integration/rust-engine.test.mjs`

---

## 1. Why the live Web Audio graph stays in Chromium

CrateLab's playback, live effects, mixer meters and offline Web Audio renders run
on Chromium's Web Audio implementation, which is already native C++ executing off
the JavaScript main thread with real-time audio callbacks. Replacing that live
graph with a Rust sidecar would require:

- streaming PCM/IPC between the browser and a local process for every live change
  (latency, underruns, device/clock drift, PipeWire/Spotify routing conflicts);
- re-implementing every AudioNode, worklet and real-time modulation curve used by
  the app, with a much higher regression risk than the current JS/Web Audio path;
- keeping two audio engines in sync for live parameter changes, transport and
  meters.

That is not a safe or quick win, so **live DSP/playback is untouched**. The Rust
binary is a request/response sidecar for offline, file-oriented work that would
otherwise block the browser's main thread or duplicate heavier analysis code:

| Work | Where it runs | Why |
| --- | --- | --- |
| Live playback, live FX, Web Audio graph | Chromium Web Audio (native C++) | already real-time native, no IPC in the audio path |
| Offline WAV analysis (`analyze`) | Rust sidecar or JS fallback | process-isolated, off the UI thread, adds true-peak + BS.1770 LUFS + clipping counts |
| Waveform peak buckets (`peaks`) | Rust sidecar or JS fallback | linear-time native scan over the WAV |
| Raw f32le → 16-bit WAV (`encode-wav`) | Rust sidecar CLI | optional convenience, not wired into the hub |

Every engine feature is **optional**: the hub keeps working and the app falls back
to the JS analyzer (`src/audio/AudioAnalyzer.ts`) when the binary is not installed.

---

## 2. CLI reference

```
cratelab-engine analyze <audio-file> [--json]
cratelab-engine peaks <audio-file> --buckets <N> [--json]
cratelab-engine validate-wav <audio-file> [--json]
cratelab-engine encode-wav <raw-f32le-file> --out <out.wav> --sample-rate <Hz> --channels <N> [--json]
cratelab-engine --help | --version
```

Exit codes: `0` success, `1` I/O or WAV decode error, `2` invalid command line
usage. Errors are printed to stderr as `error [CODE]: message` (never to stdout)
and malformed input is rejected without panicking (`#![forbid(unsafe_code)]`,
no `unwrap` on untrusted data). On success `--json` prints one compact JSON
object on stdout; without `--json` a human-readable summary is printed.

### 2.1 WAV decoding

The decoder is dependency-free (`src/wav.rs`) and accepts:

- RIFF/WAVE and RF64/WAVE (via `ds64` data size);
- PCM integer: 8-bit unsigned, 16/24/32-bit signed little-endian;
- IEEE float: 32-bit and 64-bit little-endian (non-finite samples are sanitised to 0.0);
- mono, stereo and multichannel up to 32 channels, any sample rate 1 Hz–4 MHz;
- `WAVE_FORMAT_EXTENSIBLE` wrapping PCM or IEEE float;
- chunks in any order, extra chunks (`LIST`, `JUNK`, `bext`, …), odd-size chunk padding;
- truncated/streaming data chunks (`0xFFFFFFFF` size, size past EOF, or trailing partial frame).

Unsupported encodings (ADPCM, µ-law/A-law, MP3-in-WAV, …) fail with
`UNSUPPORTED_WAV`. Compressed container formats (MP3/FLAC/OGG) are **not**
supported — decode those to WAV in the browser/Web Audio first if needed.

### 2.2 `analyze --json` output

All JS-analyzer fields are present with the same names and rounding conventions,
plus extra fields (true peak, loudness, clipping counts, format metadata):

```jsonc
{
  "engine": "cratelab-engine",
  "engineVersion": "0.1.0",
  "durationSec": 1.5,            // frames / sampleRate, 2 dp
  "sampleRate": 48000,
  "channels": 2,
  "bitsPerSample": 16,
  "sampleFormat": "pcm",         // "pcm" | "float"
  "frameCount": 72000,

  "peakDbfs": -6.0,              // sample peak, 1 dp, floor -96 (matches JS)
  "samplePeakDb": -6.0,          // same value as peakDbfs
  "truePeakDb": -5.99,           // 4x oversampled true peak, 2 dp, floor -96
  "truePeakMethod": "4x oversampled polyphase windowed-sinc FIR (32 taps/phase, 4-term Blackman-Harris window)",
  "rmsDbfs": -9.0,               // 1 dp, floor -96 (matches JS)
  "crestFactorDb": 3.0,          // max(0, peakDbfs - rmsDbfs), 1 dp
  "integratedLufs": -12.34,      // BS.1770-4 / EBU R128 integrated, 2 dp, floor -70
  "loudnessMethod": "…",

  "clippedSamples": 0,           // individual channel samples hitting full scale
  "clippingPct": 0.0,            // clippedSamples / total channel samples * 100 (4 dp)
  "isClipping": false,           // peak >= 0.98 (JS threshold) OR clippedSamples > 0
  "isSilent": false,             // rms < 0.004 (JS threshold)

  "stereoWidthPct": 37.5,        // JS formula: sideRms/(midRms+sideRms+1e-6)*200 clamped to 100, 1 dp; 0 for mono
  "spectralCentroidHz": 212,     // magnitude-weighted mean probe frequency, integer Hz
  "spectralBandsPct": {          // exact CrateLab band names, percent of probe magnitude sum, 1 dp
    "sub_20_60Hz": 1.2,
    "bass_60_250Hz": 80.6,
    "lowMid_250_800Hz": 18.2,
    "midVocal_800_2500Hz": 0.0,
    "presence_2500_6000Hz": 0.0,
    "air_6000_16000Hz": 0.0
  },
  "spectralWindows": 12,

  "estimatedPitch": "A3",        // scientific note name, or null
  "estimatedPitchHz": 220.03,    // refined frequency, or null
  "tonalSummary": "Dark, warm & hazy (Don Toliver / Midnight territory)",
  "mixNotes": ["…"]              // same heuristics/wording as the JS analyzer
}
```

`estimatedPitch` is optional in the spec but implemented. `tonalSummary` and
`mixNotes` mirror the JS analyzer so existing UI/agent text stays identical.

### 2.3 `peaks --json` output

```jsonc
{
  "engine": "cratelab-engine",
  "engineVersion": "0.1.0",
  "sampleRate": 48000,
  "channels": 2,
  "durationSec": 1.5,
  "frameCount": 72000,
  "bucketCount": 64,
  "buckets": [0.12, 0.48, /* … exactly bucketCount values in 0..1 */]
}
```

Each bucket is the maximum `|sample|` across all channels in an evenly divided
frame range (`start = floor(b*frames/N)`, `end = floor((b+1)*frames/N)`), clamped
to `0..1` and rounded to 4 decimals. `buckets` must be `1..=200000`; audio shorter
than the bucket count repeats frames so the array length always equals `bucketCount`.

### 2.4 `validate-wav` and `encode-wav`

- `validate-wav <file> [--json]` decodes the file and reports format metadata.
- `encode-wav <raw-f32le> --out <out.wav> --sample-rate <Hz> --channels <N>`
  converts interleaved little-endian float32 PCM (e.g. a raw Web Audio offline
  render dump) into a 16-bit PCM WAV (`round(clamp(x,-1,1)*32767)`). Not wired
  into the hub; available for scripts.

---

## 3. Analysis methods

All level math uses `f64` accumulators over the f32-decoded samples.

- **Sample peak / RMS / crest**: maximum `|x|` across channels; RMS is the mean
  of squared samples averaged over channels (stereo: `(L²+R²)/2`) and all frames;
  dB values use `20·log10`, reported as `-96` when the linear value is `<= 1e-6`;
  crest is `max(0, peakDbfs - rmsDbfs)` computed from the rounded dB values (JS parity).
- **True peak**: 4× oversampling with a polyphase windowed-sinc FIR. Three
  fractional phases (¼, ½, ¾ sample) each use 32 taps: `sinc(u)·w(u)` with a
  4-term Blackman-Harris window of half-width 16 samples. The maximum of the
  original samples and all interpolated phases is reported as `20·log10(tp)`.
  The scan is exact: an output window whose largest sample is below
  `samplePeak / max_phase_L1` cannot exceed the sample peak, so it is skipped.
  Multichannel inputs are scanned in parallel per channel. Expected accuracy is
  roughly ±0.15–0.35 dB near Nyquist (windowed-sinc passband ripple), well inside
  typical ±0.5 dB meter tolerances; it is an estimate, not a certified meter.
- **Integrated loudness**: ITU-R BS.1770-4 / EBU R128 via the `ebur128` crate
  (libebur128 algorithm: K-weighting, 400 ms blocks with 75% overlap, absolute
  −70 LUFS and relative −10 LU gating). Mono uses one channel; stereo and
  multichannel use the first two channels (L/R), matching CrateLab's meters.
  Clips shorter than 400 ms are zero-padded to one gating block so short one-shots
  still get a finite value. Silence or anything below the gate returns `-70.0`.
- **Spectral profile**: mirrors the JS analyzer's 48-probe method for exact parity.
  Six bands; each band is probed at 8 log-spaced frequencies at the geometric
  midpoints of 8 equal-ratio sub-ranges (`min·(max/min)^((s+0.5)/8)`), skipping
  probes `>= 0.48·sampleRate`. Each probe magnitude is computed with a Hann-windowed
  DFT stepping every 2nd sample over up to 12 representative 1024-sample windows.
  Band percentages are each band's summed magnitude over the total; the centroid
  is the magnitude-weighted mean probe frequency. This reproduces the JS numbers
  (including 1024-point main-lobe leakage and the `> 0.48·sr` probe cutoff).
  Deviation: clips shorter than 1024 samples are zero-padded and analysed, while
  the JS analyzer returns an empty profile for them.
- **Pitch**: DC is removed from the first 4096 mono samples; normalised
  autocorrelation over lags covering 65–1200 Hz; the earliest local peak reaching
  90% of the maximum (≥ 0.45 correlation) is chosen to avoid double-period
  (subharmonic) errors; parabolic interpolation refines the lag; the frequency is
  mapped to the nearest scientific note name (55–2200 Hz only, same note table as
  JS). Silent input (`centred RMS < 0.015`) returns `null`.
- **Clipping**: `clippedSamples` counts individual channel samples that hit the
  codec ceiling — integer PCM at its min/max code (`i16::MIN/MAX`, `±2^23` for
  24-bit, `±2^31`/8-bit extremes) or float samples with `|x| >= 1.0`. Float values
  above 1.0 are preserved (peak/true peak can exceed 0 dBFS). `isClipping` keeps
  the JS threshold `peak >= 0.98` and also trips when `clippedSamples > 0`.
- **Stereo width**: identical to JS: `min(100, sideRms/(midRms+sideRms+1e-6)·200)`
  computed over frame-level `mid=(L+R)/2`, `side=(L-R)/2`; mono reports `0`.
  For >2 channels, surround channels contribute to overall RMS/peak but width
  uses channels 0/1.

Dependencies: `serde`, `serde_json`, `ebur128` only (no FFT crate is needed since
the spectral profile mirrors the JS probe-DFT scheme; no C compiler required).

---

## 4. Hub endpoints (`src/bridge/audio-capture-server.mjs`)

The hub stays loopback-only and keeps its existing Host/Origin guards, CORS
headers and all previous routes. New routes:

### `GET /engine/status`

```json
{
  "ok": true,
  "available": true,
  "engine": "rust",
  "fallback": null,
  "version": "0.1.0",
  "limits": { "maxBodyBytes": 100663296, "timeoutMs": 30000, "maxBuckets": 200000 }
}
```

When no usable binary is found: `available: false`, `engine: "js"`, `fallback: "js"`, `version: null`, HTTP 200.
`GET /health` also gains an additive `rustEngine: boolean` field.

### `POST /engine/analyze`

Request JSON (one of):

- `{ "wavBase64": "<base64 or data:audio/wav;base64,…>" }`
- `{ "path": "/absolute/path/to/file.wav" }`

Response `200`:

```json
{ "ok": true, "engine": "rust", "engineVersion": "0.1.0", "elapsedMs": 12, "...": "all analyze fields at top level" }
```

### `POST /engine/peaks`

Request JSON: `{ "wavBase64": "…" | "path": "…", "buckets": 64 }`.

Response `200`: `{ ok: true, engine: "rust", engineVersion, elapsedMs, sampleRate, channels, durationSec, frameCount, bucketCount, buckets: [ … ] }`.

### Errors (always JSON, hub never crashes)

| HTTP | `code` | When |
| --- | --- | --- |
| 503 | `ENGINE_UNAVAILABLE` | binary missing/not executable (`fallback: "js"`); clients should fall back to JS |
| 400 | `INVALID_JSON`, `INVALID_INPUT`, `INVALID_BASE64`, `INVALID_AUDIO`, `INVALID_PATH`, `INVALID_BUCKETS` | malformed request |
| 405 | `METHOD_NOT_ALLOWED` | non-POST on `/engine/analyze` or `/engine/peaks` |
| 413 | `PAYLOAD_TOO_LARGE` | body above `CRATELAB_ENGINE_MAX_BYTES` |
| 422 | `ENGINE_FAILED` (+ `engineCode`) | Rust rejected the audio (`INVALID_WAV`, `UNSUPPORTED_WAV`, `IO_ERROR`, `INVALID_ARGS`) |
| 504 | `ENGINE_TIMEOUT` | sidecar exceeded `CRATELAB_ENGINE_TIMEOUT_MS` (killed with SIGKILL) |
| 500 | `ENGINE_SPAWN_FAILED`, `ENGINE_BAD_OUTPUT`, `ENGINE_OUTPUT_LIMIT`, `ENGINE_INTERNAL` | other failures |

All non-200 error bodies include `ok: false` and `fallback: "js"`.

### Binary resolution

1. `CRATELAB_ENGINE_BIN` — explicit override; `"none"`, `"off"`, `"0"` or `"false"` disables the engine. When set to a path that does not exist, **no** other candidate is tried (useful to force fallback).
2. `<hub dir>/cratelab-engine(.exe)` — sibling of the running hub (installed app: `dist/cratelab/server/`).
3. `<repo>/dist/cratelab/server/cratelab-engine(.exe)`.
4. `<repo>/rust/cratelab-engine/target/release/cratelab-engine(.exe)` (dev convenience).

A candidate must be a regular file with execute permission.

### Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `CRATELAB_ENGINE_BIN` | unset | explicit binary path, or `none` to disable |
| `CRATELAB_ENGINE_MAX_BYTES` | `100663296` (96 MiB) | max JSON request body (clamped 1 KiB–256 MiB) |
| `CRATELAB_ENGINE_TIMEOUT_MS` | `30000` | per-request sidecar timeout in ms (clamped 100–300000) |
| `CRATELAB_ENGINE_ALLOWED_DIRS` | unset | extra directories (path-delimiter separated) allowed for `{path}` inputs |

### Input handling & safety

- JSON body is read with a hard byte cap (`readBodyLimited`); oversized uploads get `413` and the connection is closed.
- `wavBase64`: optional `data:…;base64,` prefix is stripped, whitespace removed, strict base64 charset check, decoded size checked, and the bytes must start with `RIFF`/`RF64` + `WAVE`. The decoded WAV is written to a private temp directory (`fs.mkdtempSync` under `os.tmpdir()`) and removed in `finally` after the sidecar exits.
- `path`: must be an absolute path that resolves (`realpathSync`, so symlinks cannot escape) to a non-empty regular `.wav`/`.wave` file **inside** an allowed root: the OS temp dir (which includes `cratelab-renders`), the installed `kits` directory, and any `CRATELAB_ENGINE_ALLOWED_DIRS` entries. Anything else returns `400 INVALID_PATH`. This blocks arbitrary file reads (e.g. `/etc/passwd`) and symlink escapes.
- Sidecar stdout is capped at 32 MiB; stderr at 8 KiB of context; timeouts kill the child.

---

## 5. Browser client (`src/engine/rustEngineClient.ts`)

Browser-safe (`fetch`, `Blob`, `btoa`, `AbortController`; no Node imports), bundles
for the Spicetify app, extension, standalone preview and tests with esbuild
`platform: "browser"`.

```ts
import {
  analyzeWavWithRust,
  peaksWithRust,
  getRustEngineStatus,
  isRustEngineAvailable,
  RustEngineError,
} from "./engine/rustEngineClient";

const report = await analyzeWavWithRust(wavBlob);          // RustAnalyzeResult | null
const jsReport = report ?? analyzeAudioBuffer(audioBuffer); // JS fallback

const peaks = await peaksWithRust(wavBlob, 512);            // RustPeaksResult | null
```

- Input types: `Blob`, base64 `string` (with or without `data:` prefix), `ArrayBuffer`, `Uint8Array`.
- Options (`RustEngineOptions`): `baseUrl` (default `http://127.0.0.1:47891`), `timeoutMs` (default 30000), `signal` (`AbortSignal`).
- `analyzeWavWithRust` / `peaksWithRust` return **`null`** when the engine is unavailable: HTTP 503 / `ENGINE_UNAVAILABLE`, hub unreachable, network/CORS failure, or client timeout. Callers fall back to JS on `null`.
- Caller-initiated `AbortSignal` aborts reject with an `AbortError` (so cancellation is observable rather than silently falling back).
- Invalid input / engine decode failure rejects with `RustEngineError` (`status`, `code`).
- `peaksWithRust` validates `buckets >= 1` and clamps to `200000`.
- `getRustEngineStatus` returns `null` when the hub itself is unreachable; `isRustEngineAvailable` returns a boolean.
- Result types `RustAnalyzeResult`, `RustPeaksResult`, `RustEngineStatus` are exported for the integrator. `RustAnalyzeResult` includes every JS `AcousticReport` field plus `truePeakDb`, `integratedLufs`, `samplePeakDb`, `clippedSamples`, `estimatedPitchHz`, `clippingPct`, format metadata and method strings.

Suggested AppShell integration (left to the integrator): when exporting/bouncing
WAVs or running agent `analyze_audio`, encode the WAV bytes to a `Blob` and call
`analyzeWavWithRust`; on `null` continue with the existing JS analyzer. Nothing
in `src/ui/**` or `src/audio/**` was modified by this workstream.

---

## 6. Build & install

Requirements: Rust toolchain with `cargo` (tested with 1.94; `edition = "2021"`),
network access to crates.io on first build (or a warm cargo cache). The release
profile uses thin LTO, one codegen unit, strip, and `panic = "abort"`; binary
size is about 0.5 MB. `Cargo.lock` is committed and builds use `--locked`.

```bash
# Build and install into dist/cratelab/server/cratelab-engine
node scripts/build-rust.mjs

# Desired package.json scripts (package.json intentionally not edited here):
#   "build:rust": "node scripts/build-rust.mjs"
#   "bench:rust": "node scripts/bench-rust-engine.mjs"

# Optional flags
node scripts/build-rust.mjs --optional   # exit 0 with warning if cargo/build unavailable
node scripts/build-rust.mjs --offline    # pass --offline to cargo
node scripts/build-rust.mjs --quiet
```

Behaviour of `scripts/build-rust.mjs`:

- If `cargo` is missing: prints a skip message and exits 0 (JS fallback stays active).
- Otherwise runs `cargo build --release --locked --manifest-path rust/cratelab-engine/Cargo.toml`, copies the binary to `dist/cratelab/server/cratelab-engine`, `chmod +x`, and prints the installed version.
- If cargo is present but the build fails (e.g. offline without cache), it exits 1 with a clear message unless `--optional` / `CRATELAB_RUST_OPTIONAL=1` is set.

`scripts/install-spicetify.sh` was updated to run `scripts/build-rust.mjs --optional`
after `npm run build` (skip with `CRATELAB_SKIP_RUST=1`), copy
`dist/cratelab/server/cratelab-engine` into the installed `server/` directory and
`chmod +x` it when present, and print a note when it is not built.

`dist/` is gitignored, so the compiled binary is produced on demand by the build
script; the hub also discovers `rust/cratelab-engine/target/release/cratelab-engine`
when running from a repo checkout.

---

## 7. Tests

```bash
cd rust/cratelab-engine && cargo test        # 41 unit tests (WAV, DSP, analysis, peaks, errors)
cd rust/cratelab-engine && cargo build --release
node --test tests/integration/rust-engine.test.mjs   # or: npm run test:qa
node --check src/bridge/audio-capture-server.mjs
npx tsc --noEmit
node scripts/bench-rust-engine.mjs [--json] [--seconds 30] [--buckets 2000] [--runs 3]
```

`tests/integration/rust-engine.test.mjs`:

- builds the binary via `scripts/build-rust.mjs --optional --quiet` when needed (or uses `CRATELAB_ENGINE_BIN` / an existing build) and is skipped with a clear reason when cargo and the binary are both unavailable;
- generates fixtures at runtime (220 Hz stereo 48 kHz PCM16, 24-bit/32-bit/float/mono/odd-rate variants, clipping float WAV, silence, corrupt files);
- checks `analyze` fields, ranges, band names/sum, pitch, clipping, silence and human output;
- checks `peaks` bucket count, range and peak values;
- checks exit codes, stderr codes, `--help`, `--version`, and no panics on malformed input;
- checks `validate-wav` and `encode-wav` round-trip;
- starts real hub processes on free loopback ports to test `/engine/analyze`, `/engine/peaks`, `/engine/status`, `/health`, input validation, path-escape rejection, 413 body limit, 503 `ENGINE_UNAVAILABLE` fallback, and unchanged existing routes;
- bundles `src/engine/rustEngineClient.ts` with esbuild (`platform: "browser"`) and exercises Blob/base64 inputs, fallback-to-null, error handling and abort behaviour.

Rust unit tests cover WAV parsing for every encoding, extensible headers, extra/odd chunks, truncated data, streaming placeholders, truncation/corruption loops (no panics), EBU calibration tone, true-peak inter-sample recovery, spectral band placement, pitch/note mapping, stereo width extremes, clipping detection, peaks edge cases and JSON shape/band names.

---

## 8. Benchmark: Rust vs JS analyzer

`node scripts/bench-rust-engine.mjs` generates a deterministic 30 s stereo
48 kHz 16-bit "music-like" WAV (kick, bass, pads, lead, hats, noise; 5.49 MiB),
runs the JS reference analyzer (a copy of `src/audio/AudioAnalyzer.ts` math
operating on already-decoded `Float32Array`s, as the in-app path does) and the
Rust sidecar on that file, taking the median of 3 timed runs after a warm-up.
Rust timings are **whole-process wall clock** (`analyze`/`peaks` include process
spawn, WAV decode and JSON output); JS timings are analysis-only (excluding the
native `decodeAudioData` step). Measured on the development machine (16 vCPU):

| Operation (30 s stereo WAV) | JS median | Rust median (wall) | Ratio |
| --- | --- | --- | --- |
| `analyze` | 8.85 ms | 32.96 ms | 0.27× (Rust slower in wall clock) |
| `peaks` (2000 buckets) | 1.74 ms | 8.01 ms | 0.22× (Rust slower in wall clock) |

In-process, the Rust binary spends roughly: 4 ms WAV decode, ~19 ms true peak
(pruned 4× FIR, parallel over channels; runs concurrently with loudness), ~18 ms
BS.1770 loudness (main thread), ~2.7 ms spectral probes, ~1.5 ms pitch, plus
~5–8 ms process spawn/JSON overhead. Median of 3 timed runs after a warm-up.

Metric parity on the benchmark fixture (Rust vs JS): `peakDbfs`, `rmsDbfs`,
`crestFactorDb`, `stereoWidthPct`, `spectralCentroidHz`, all six
`spectralBandsPct` values, and `estimatedPitch` all matched exactly (diff 0).
Rust additionally reports `integratedLufs` (-13.35) and `truePeakDb` (-2.82),
which the JS analyzer does not compute. Peak bucket maxima matched (0.677 vs 0.677).

Interpretation (be honest about what this means):

- For a single 30 s file the Rust sidecar is **not faster end-to-end** than the
  in-process JS analyzer: process spawn + WAV decode + two extra heavyweight
  measurements (true peak, BS.1770) cost more than the ~9 ms JS analysis. The JS
  analyzer is already fast for short buffers and benefits from Chromium having
  decoded the audio natively.
- The Rust sidecar earns its place by (1) producing metrics the JS analyzer lacks
  (inter-sample true peak, gated integrated LUFS, explicit clipping counts), (2)
  running in a separate process so heavier work (long files, batch analysis of
  stems/exports, agent tooling) never blocks the UI/audio thread, (3) doing the
  WAV decode and peak scan natively without allocating browser AudioBuffers, and
  (4) providing a native path for further offline workloads. The hub can call it
  asynchronously while the UI stays responsive.
- Because the engine is optional and returns `null` on unavailability, callers
  can choose Rust when they want the extra metrics/off-main-thread work and fall
  back to JS otherwise. Short interactive analyses do not have to use Rust.

---

## 9. Limitations

- **WAV only** (PCM 8/16/24/32-bit, float 32/64, mono/stereo/multichannel ≤32, any rate). No MP3/FLAC/OGG/AAC decoding; no compressed-format crate is bundled to keep the binary small and dependency-light. Decode to WAV first for those.
- **Not a live audio engine**: no streaming, no AudioWorklet replacement, no live DSP. Do not route playback through it.
- **True peak is an estimate** (4× windowed-sinc FIR), typically within ±0.15–0.35 dB, not a certified BS.1770 meter.
- **LUFS** follows ebur128/BS.1770-4 for mono/stereo; for >2 channels only L/R are metered for loudness (overall RMS/peak still use all channels). Clips under 400 ms are zero-padded to one gating block; gated silence floors at `-70.0` (JS meters use `-Infinity`, JSON requires finite numbers).
- **Spectral parity quirks are intentional**: the probe method inherits the JS analyzer's 1024-point window leakage and `≥ 0.48·sr` probe cutoff (e.g. 220 Hz is ~81% bass / ~18% low-mid rather than 100% bass; probes above 11.52 kHz at 48 kHz are excluded, whose step-2 aliases land in lower bands in JS). Clips shorter than 1024 samples are zero-padded instead of returning an empty profile.
- **Per-request process spawn** (~5–8 ms) — no long-lived daemon; fine for interactive use and avoids state/lifecycle complexity. Base64 requests are staged through a temp file under `os.tmpdir()` and removed after each call; up to 96 MiB JSON bodies by default.
- **Rust toolchain needed to build**; if cargo or network is unavailable the build script skips/`--optional` keeps the app fully functional on the JS fallback. The compiled binary lives in gitignored `dist/`.
- Hub path inputs are deliberately restricted to temp/renders/kits/opted-in directories; use the base64 form for in-browser blobs and exports.
- No `package.json` changes were made by this workstream; the integrator should add `"build:rust": "node scripts/build-rust.mjs"` (and optionally `"bench:rust": "node scripts/bench-rust-engine.mjs"`) to scripts.
