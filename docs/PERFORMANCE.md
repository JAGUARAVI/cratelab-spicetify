# Performance plan and architecture

This document records the performance work completed for the Spotify UI and
audio engine, and the architectural decision on a Rust audio backend.

## Reported symptoms

- Live playback in Spotify becomes heavier as the arrangement grows.
- Switching to the Sequencer / Mixer and adjusting controls feels laggy.
- Large sessions (many clips, automation lanes, tracks) make the UI stutter.
- Offline bounces and audio analysis take noticeable time.

## Diagnosis

CrateLab runs inside Spotify's Chromium renderer. The hot path is split across
three layers, and they have different fixes:

1. **React/DOM/CSS (largest source of perceived lag).**
   - `AppShell` owns almost all state and re-renders a very large tree.
   - Playhead updates flowed through the root component.
   - Mixer meter updates replaced React state at 20 Hz, re-rendering every
     channel strip.
   - `NodeEditor` and `WaveformCanvas` run 60 fps `requestAnimationFrame` loops.
   - Clip rows and waveform SVGs were rebuilt during unrelated renders.
   - Large `backdrop-filter` layers cost GPU time in Spotify's embedded
     Chromium.

2. **Web Audio graph and JS scheduling.**
   - `DawTransport.tick()` runs every 20 ms and repeatedly allocated/filtered
     state while resolving tracks, automation, buses and sidechain keys.
   - Repeated slice/clip voices copied sample buffers on every hit in both live
     and offline paths.
   - Offline rendering wrote dense parameter automation and compiled FX
     graphs that could be reused.
   - Web Audio DSP nodes themselves execute in native C++ inside Chromium;
     replacing the live graph with a native process would add routing latency
     and could not match the Web Audio effects without a full reimplementation.

3. **CPU-heavy offline/analysis work.**
   - WAV encoding, waveform peaks, loudness/true-peak measurement and spectral
     analysis run off the real-time audio path.

## Decision on Rust (evaluated, not shipped)

The Rust sidecar (`cratelab-engine`) was prototyped and benchmarked on
`perf/rust-engine`, then reverted from `main` (`2f7b4eb`). On a 30 s stereo
48 kHz WAV it was slower end-to-end than the existing in-process JS path:

| Operation | JS | Rust sidecar (whole process) |
|---|---:|---:|
| `analyze` | ~8.9 ms | ~33 ms |
| `peaks` (2000 buckets) | ~1.7 ms | ~8 ms |

Process startup, WAV decoding and extra LUFS/true-peak work outweighed the
analysis itself; the sidecar also added build, CI, memory and IPC complexity.
It did not address live playback lag, because Chromium's Web Audio graph
already runs native C++ off the JavaScript thread.

Decision: **do not ship a native audio sidecar.** The Rust branch remains in
git history if a future batched/offline renderer needs it; the build,
installer, hub and app are pure JS/Web Audio.

## Render cache, track freeze and playback modes

To keep large sessions responsive during playback, CrateLab layers an
in-memory render cache (`src/audio/RenderCache.ts`) over the live scheduler:

- **Performance mix (pre-master).** `renderArrangementAudio(..., { applyMaster:
  false, bypassOutputHighpass: true, includeReturns: true })` renders chunks
  into the cache. `DawTransport.setPerformancePlayback()` schedules those chunk
  buffers instead of synthesizing tracks live, and the live master strip
  (limiter, mono/dim, trims) still applies to playback. Fingerprints are
  pre-master so mastering changes do not invalidate the mix.
- **Render-ahead sections and ready map.** Projects are planned in configurable
  bar chunks (1/2/4/8/16 bars, default 8). The status bar and `ReadyMap` show
  ready, rendering, stale and empty sections per chunk, loop bounds, cache
  bytes, render progress and quality. Missing contiguous chunks are coalesced
  into larger offline passes (up to the 120 s section span) so an empty cache
  does not recompile the full graph and pay a tail for every chunk; full
  renders longer than 300 seconds fall back to section rendering automatically;
  unfinished sections remain cached when a render is cancelled.
- **Adaptive background caching (Auto).** With Auto enabled (default), the
  cache is filled like a TCP slow-start stream instead of rendering the whole
  song upfront. A scheduler keeps the current chunk plus an adaptive lookahead
  window around the playhead: it starts at **1 chunk ahead**, doubles
  (`1 → 2 → 4 → 8 …`) whenever a chunk renders comfortably faster than its
  playback duration, and halves back toward 1 when rendering falls behind
  real-time playback. Paused, only the current chunk is pre-cached. Pressing
  Play starts the lookahead loop immediately and also runs after Clear cache
  suppressed the idle timer. If the adaptive window happens to cover the whole
  project/loop, playback promotes to the cached mix once stopped (deferred
  while playing so audio is not cut). Auto can be toggled off in the render
  bar; Cancel and Clear cache suppress auto-render for the current revision
  until the next edit.
- **Quality options.** Draft renders at 32 kHz for iteration; Studio renders at
  48 kHz for delivery. Any project, strip, tempo or render-setting change
  invalidates the performance cache and switches playback back to Live.
- **Track freeze.** `renderTrackFreezeAudio()` renders one sampler, drum or
  synth track's source plus channel strip pre-routing. Frozen playback uses a
  neutralized live channel chain so faders, pan, width, mute/solo, sends and
  bus FX remain live. Fingerprints cover source events, strip EQ/comp,
  tempo/meter/swing/speed, automation/controllers and sidechain key source;
  fader/pan/routing edits intentionally do not stale a freeze. Stale freezes
  are dropped automatically and their cache entries removed.
- **LRU/pinning.** The cache is byte-budgeted (256 MB default), pins active
  frozen-track buffers, and is invalidated wholesale on project/settings
  changes. MCP exposes `get_render_status`, `render_performance_mix`,
  `set_playback_mode`, `clear_render_cache`, `freeze_track` and
  `unfreeze_track`.

## Implemented workstreams

| Workstream | Branch / commit | Focus |
|---|---|---|
| A — UI/render | `perf/ui` → `3eb9695` | Isolated playhead store and uncontrolled cursors, memoized sequence/clip lanes, isolated mixer meter components, rAF culling + DPR cap, CSS containment and reduced backdrop blur |
| Persistent host | `cae73e0` | Module-level React root + DOM container parked offscreen across Spotify route changes instead of unmounting; audio/state stay alive when navigating tabs |
| B — Audio engine | `perf/audio` → `80a316f` | Cached scheduler derivations/routing/events, live channel strips, prepared slice cache, lighter automation ramps, streaming loudness, in-place FX compile updates, faster WAV encode and offline render |
| C — Rust accelerator | `perf/rust-engine` (reverted) | Prototype measured slower than JS; dropped from the shipping build |

Resulting improvements measured on the workstream harnesses:

- Mixer meter update p95: **33.1 ms → 17.1 ms**, with 0 jank frames.
- WAV encoding: **67 ms → 14 ms** (~4.8× faster).
- Offline arrangement render: **166.9 ms → 84 ms** (~2× faster).
- Live scheduler tick: **~22% faster** with no steady-state graph/node churn.
- Persistent app: CrateLab Hub stayed connected and project state survived
  navigating to `spotify:home` and back.

## Acceptance criteria

- `npx tsc --noEmit` and `npm run build` clean.
- `npm test`, `npm run test:render`, `npm run test:ui`, `npm run test:ux`,
  `npm run test:qa`, strict licence audit and benchmark budgets pass.
- No audible/functional regressions in live playback, stems, range bounce,
  sidechain, limiter, clips or automation.
- UI: heavy panels do not re-render at playhead/meter cadence; large session
  interaction remains responsive in Spotify.
- Audio: no per-tick graph/node churn; bounded buffer caches; render parity
  tests stay within existing tolerances.
- Rust: not part of the build, installer, test suite or runtime.

## Reproducing the checks

```bash
npx tsc --noEmit
npm test
npm run test:render
npm run test:ui
npm run test:ux
npm run test:qa
npm run audit:licenses -- --strict
npm run bench -- --assert
```

The Node benchmark covers pure scheduling, SMF encode/parse, WAV encoding,
project validation, persistence JSON and library search. Live Web Audio CPU,
node counts, bounce DSP time and Spotify DevTools traces are spot-checked in
the running app as described in `docs/MCP.md`.
