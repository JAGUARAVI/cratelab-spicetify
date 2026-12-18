> **ARCHIVED / NOT ACTIVE:** The custom Rust backend, native plugin hosting and native audio bridge are not part of the current CrateLab roadmap. See `docs/BACKGROUND-FEATURE-PLAN.md` for the Spotify-native plan. Preserve this document for historical/reference only.

# CrateLab Rust native bridge

CrateLab stays a Spicetify/Spotify custom app. The Rust bridge is a native local
companion that unlocks what Chromium/CEF cannot do: low-latency multi-channel
audio I/O, native plugin hosting, sample-accurate MIDI/link, heavy DSP,
high-quality time-stretch, native analysis, encoders and large sample streaming.
The Spotify UI, Spicetify integration, session browser and MCP agent surface
remain the product front end.

## Topology

```
Spotify Desktop
└─ Spicetify custom app (React/TS, Web Audio for built-in instruments)
   ├─ HTTP/SSE /agent/*, /sessions/*  ── Node hub + MCP (existing)
   └─ HTTP/WS /native/*              ── Rust bridge (new)
                                           ├─ cpal audio engine
                                           ├─ CLAP/VST3/AU plugin host
                                           ├─ PipeWire/Pulse Spotify capture
                                           ├─ native MIDI + Ableton Link
                                           ├─ DSP / analysis / encoders
                                           └─ sample streaming from disk
```

The Node hub remains the compatibility/control plane for MCP and Spotify-facing
agent commands. It proxies native commands to Rust and keeps working when the
Rust bridge is absent. The audio path never goes through Node.

### Why not rewrite everything in Rust immediately

The existing Web Audio graph already runs native Chromium audio off the JS
thread. Rewriting every built-in synth/FX/transport in Rust would create two
clocks, two parameter models and a huge regression surface. Rust owns the paths
where it wins: native I/O, external plugins, heavy offline DSP, large sample
streaming, analysis, encoding and sample-accurate synchronization. Built-in
instruments continue on Web Audio until a feature explicitly needs the native
engine.

## Crates

```
rust/Cargo.toml
rust/crates/
  cratelab-protocol   shared serde JSON/binary protocol, IDs, capabilities
  cratelab-bridge     HTTP/WS daemon, config, auth, process lifecycle
  cratelab-audio      cpal engine, graph, transport, recording, monitoring
  cratelab-capture    PipeWire/Pulse Spotify capture and live-FX routing
  cratelab-dsp        resampling, time-stretch, pitch, EQ/dynamics, pitch detect
  cratelab-plugins    CLAP/VST3/AU host, scan, state, parameter automation
  cratelab-analysis  BPM/key/onset/audio-to-MIDI/similarity/stem helpers
  cratelab-encode     WAV/FLAC/MP3/AAC/OGG, dither, metadata
  cratelab-midi       native MIDI, clock, MPE, Ableton Link
```

## Real-time rules

The audio callback must never allocate, lock, log, syscall, read files, wait or
drop a real-time-safe deadline.

- Preallocated graph and buffers; topology/parameter changes through lock-free
  command rings and swapped at block boundaries.
- SPSC rings (`rtrb`) for UI/control → audio and audio → meters/streams.
- Fixed block sizes (64/128/256 frames), 48 kHz internal rate, explicit
  resampling at ingress/egress.
- `audio_thread_priority` for real-time thread priority; optional CPU pinning.
- SIMD-friendly planar f32 processing, `wide`/`std::simd`, `realfft`, `rubato`,
  `ebur128`, `biquad`.
- No per-block virtual dispatch; graph nodes are enum/boxed trait objects
  prepared off-thread, process calls inlined where possible.
- Denormal protection, NaN guards, click-free parameter smoothing.
- `mimalloc` for non-RT allocations; memory-mapped sample streaming with
  prefetch and bounded caches.
- Criterion benchmarks + `perf`/flamegraph gates for callback budget, 128-track
  mix, plugin hosting, stretch, analysis and encode throughput.

## Native API

Localhost-only, token-authenticated, CORS allowlist. The daemon listens on
`127.0.0.1:47892` by default; clients accept an explicit base URL.

- `GET /native/health`
- `GET /native/capabilities`
- `GET/POST /native/devices`
- `POST /native/transport`, `/native/record/start`, `/native/record/stop`
- `WS /native/audio` — binary PCM/event frames, timestamped clock
- `GET/POST /native/plugins` — scan/load/unload, parameters, state, editor
- `POST /native/analyze`, `/native/stretch`, `/native/encode`
- `GET /native/sample/info?path=` — sample metadata (frames, sample rate, channels)
- `GET /native/sample/stream?path=&startFrame=&frames=` — interleaved f32le PCM window
  (`application/octet-stream`; base64 JSON is accepted as a proxy-friendly fallback)
- `GET/POST /native/midi`, `/native/link`
- `POST /native/capture/start|stop`, `/native/capture/route`

Every endpoint returns typed JSON and a real error when the required device,
plugin or encoder is unavailable. No mock paths.

## Spotify capture

Port the existing feedback-free capture logic:

- Find Spotify's native sink-input and route it to a dedicated null sink for
  live FX, then restore the original sink on stop.
- Capture 48 kHz stereo PCM via PipeWire/Pulse; expose timestamped blocks to the
  engine and stream/WAV writer.
- Preserve Spicetify metadata/BPM/key/beats integration in the UI.
- Keep the existing Node capture implementation as a fallback; Rust is preferred
  when built and healthy.

## Safety and failure modes

- Plugin host in a separate process for crash isolation; automatic restart and
  state reload.
- Audio device loss → engine stops cleanly, UI receives a typed event, retry.
- Rust unavailable → UI falls back to Web Audio and disables native-only
  features with an explicit message.
- No fake plugin/device entries, no silent no-ops, no fabricated audio.

## Performance verification

Required benchmarks:

- Audio callback p99 under 1 ms for 128 tracks / 64-frame blocks on the target
  host.
- Spotify capture-to-engine latency and drift over 10 minutes.
- 8-channel record/monitor round-trip.
- 100+ plugin parameter automations without priority inversion.
- Time-stretch 10-minute stereo file throughput and quality checks.
- BPM/key/audio-to-MIDI accuracy on fixture corpus.
- FLAC/MP3/AAC encode throughput and decode verification.
- Memory ceiling for streaming a multi-GB multisample library.

All benchmark results and hardware details are recorded in `docs/RUST-BENCH.md`.
