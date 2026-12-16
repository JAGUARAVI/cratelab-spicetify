# Performance plan and architecture

This document records the performance work split across three parallel
workstreams and the architectural decision on a Rust audio backend.

## Reported symptoms

- Live playback in Spotify becomes heavier as the arrangement grows.
- Switching to the Sequencer / Mixer and adjusting controls feels laggy.
- Large sessions (many clips, automation lanes, tracks) make the UI stutter.
- Offline bounces and audio analysis take noticeable time.

## Diagnosis

CrateLab runs inside Spotify's Chromium renderer. The hot path is split across
three different layers, and they have different fixes:

1. **React/DOM/CSS (largest source of perceived lag).**
   - `AppShell` owns almost all state and re-renders a very large tree.
   - Playhead updates flow through the root component.
   - `Mixer` meter updates replace React state at 20 Hz, re-rendering every
     channel strip.
   - `NodeEditor` and `WaveformCanvas` run 60 fps `requestAnimationFrame` loops.
   - Clip rows and waveform SVGs are rebuilt during unrelated renders.
   - Large `backdrop-filter` layers cost GPU time in Spotify's embedded
     Chromium.

2. **Web Audio graph and JS scheduling.**
   - `DawTransport.tick()` runs every 20 ms and repeatedly allocates/filter
     state while resolving tracks, automation, buses and sidechain keys.
   - Repeated slice/clip voices copy sample buffers on every hit in both live
     and offline paths.
   - Offline rendering writes dense parameter automation and compiles FX
     graphs that can be reused.
   - Web Audio DSP nodes themselves execute in native C++ inside Chromium;
     replacing the live graph with a native process would add routing latency
     and could not match the Web Audio effects without a full reimplementation.

3. **CPU-heavy offline/analysis work.**
   - WAV decoding/encoding, waveform peaks, loudness/true-peak measurement and
     spectral analysis are well suited to a native Rust sidecar. They do not
     sit on the real-time audio path, so they can be moved out of the renderer
     safely with a JS fallback.

## Decision on Rust

The live real-time graph stays on Web Audio inside Chromium. A native Rust
process cannot join Chromium's Web Audio graph zero-copy without becoming an
audio device/router and adding latency, and a partial Rust rewrite of
NovaSynth, convolution reverb, chorus, compressor, drums and samplers would
risk audible parity regressions.

Instead we implement a **Rust audio accelerator sidecar** (`cratelab-engine`):

- Lives in `rust/cratelab-engine/`, built as an optional release binary and
  bundled next to the local hub.
- Handles WAV analysis (peak/RMS, true peak, LUFS, spectral balance, stereo
  width), waveform peak extraction and other offline measurement.
- Exposed by the loopback hub via `/engine/analyze` and `/engine/peaks`.
- The app keeps its existing JS analyzer as fallback; if the binary is missing
  or fails, behaviour is unchanged.
- Benchmarked against the JS implementation. Live playback never depends on
  the sidecar.

A future native renderer for offline bounces can reuse this crate once the DSP
kernels have parity tests against the Web Audio renderer; it is explicitly out
of scope for this pass.

## Parallel workstreams

| Workstream | Branch / worktree | Ownership | Focus |
|---|---|---|---|
| A — UI/render | `perf/ui` / `/tmp/opencode/wt-perf-ui` | `src/ui/**` | Isolate playhead state, memoize heavy panels/clip lanes, isolate mixer meters, throttle/cull rAF canvases, CSS compositing cost |
| B — Audio engine | `perf/audio` / `/tmp/opencode/wt-perf-audio` | `src/audio/**`, sample/asset caching | Allocation-free steady-state tick, cached buses/slices/clip buffers, offline render and WAV encode speed, meter allocation reuse |
| C — Rust accelerator | `perf/rust-engine` / `/tmp/opencode/wt-perf-rust` | `rust/**`, `src/engine/**`, hub engine endpoints, build tooling | Native WAV analysis/peaks sidecar, hub API, JS fallback, comparison bench and integration tests |

Workstreams have disjoint file ownership so they can run concurrently. The
integrator merges A → B → C, wires the Rust client into analysis paths with
fallback, and runs the full suite plus the live Spotify check.

## Acceptance criteria

- `npx tsc --noEmit`, `npm run build` clean.
- `npm test`, `npm run test:render`, `npm run test:ui`, `npm run test:ux`,
  `npm run test:qa`, strict licence audit and benchmark budgets pass.
- No audible/functional regressions in live playback, stems, range bounce,
  sidechain, limiter, clips or automation.
- UI: heavy panels do not re-render at playhead/meter cadence; large session
  interaction remains responsive in Spotify.
- Audio: no per-tick graph/node churn; bounded buffer caches; render parity
  tests stay within existing tolerances.
- Rust: release binary passes unit/integration tests and hub endpoints return
  real analysis; missing binary cleanly falls back to JS.

## Follow-up measurements

Final before/after numbers are recorded after integration in the workstream
reports and in `CHANGELOG.md` when the optimization release is cut.
