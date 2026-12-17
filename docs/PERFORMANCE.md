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

## Render cache, track freeze and hybrid playback

To keep large sessions responsive during playback, CrateLab layers an
in-memory render cache (`src/audio/RenderCache.ts`) over the live scheduler:

- **Hybrid performance mix (pre-master).** `renderArrangementAudio(...,
  { applyMaster: false, bypassOutputHighpass: true, includeReturns: true })`
  renders chunks into the cache. Playback is automatically hybrid: cached
  segments are scheduled from their rendered buffers, while any range without a
  valid cached segment keeps synthesizing live. There is no manual
  Live/Performance switch; the transport rebuilds the descriptor as cache
  sections become ready. The live master strip (limiter, mono/dim, trims) still
  applies to both sources, and fingerprints are pre-master so mastering changes
  do not invalidate the mix. `set_playback_mode` remains as a compatibility MCP
  control only.
- **Render-ahead sections and ready map.** Projects are planned in configurable
  bar chunks (1/2/4/8/16 bars, default 8). The status bar and `ReadyMap` show
  ready, rendering, stale and empty sections per chunk, loop bounds, cache
  bytes, render progress and quality. Missing contiguous chunks are coalesced
  into larger offline passes (up to 32 s when parallel contexts are available,
  otherwise up to 120 s) so an empty cache does not recompile the full graph and
  pay a tail for every chunk; full renders longer than 300 seconds fall back to
  section rendering automatically; unfinished sections remain cached when a
  render is cancelled.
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
  48 kHz for delivery. Quality or chunk-layout changes alter the render geometry
  and clear the performance cache; ordinary project edits do not.
- **Section-scoped invalidation.** Each cached range stores a fingerprint of the
  events, automation, controllers and FX that can be heard inside it, plus a
  32-beat look-behind so reverb/delay tails from edits just before the range
  invalidate it too. Editing bar 30 only drops the ranges covering bar 30 (and
  the following range when a tail can reach it); earlier and later sections stay
  warm and hybrid playback keeps using them. Tempo, meter, project length, FX
  graph, routing and render settings remain conservative and invalidate all
  performance ranges. Stale track-freeze buffers are handled separately.
- **Track freeze.** `renderTrackFreezeAudio()` renders one sampler, drum or
  synth track's source plus channel strip pre-routing. Frozen playback uses a
  neutralized live channel chain so faders, pan, width, mute/solo, sends and
  bus FX remain live. Fingerprints cover source events, strip EQ/comp,
  tempo/meter/swing/speed, automation/controllers and sidechain key source;
  fader/pan/routing edits intentionally do not stale a freeze. Stale freezes
  are dropped automatically and their cache entries removed.
- **Long renders are bounded but genuinely parallel.** Performance-cache
  renders and master bounces over 45 s split into chunks that render on multiple
  OfflineAudioContexts (bounded by hardware concurrency and playback state),
  stitch deterministically, and fall back to the sequential path on failure.
- **Persistent cache.** Rendered buffers and frozen tracks are persisted to
  `<CrateLabSessions>/render-cache/` as lossless IEEE-float 32-bit WAV plus JSON
  metadata. The entry id includes the section/track fingerprint, so hydration
  only loads ranges whose current fingerprint (with the 32-beat tail look-behind)
  still matches; stale entries are deleted on edit, quality change, unfreeze or
  Clear cache. Disk storage is LRU-bounded (1 GiB default) and survives Spotify
  reloads without re-rendering.
- **LRU/pinning.** The cache is byte-budgeted (256 MB default), pins active
  frozen-track buffers, and drops only the performance ranges whose section
  fingerprint no longer matches (or, conservatively, all ranges on
  quality/geometry changes). MCP exposes `get_render_status`,
  `render_performance_mix`, `set_playback_mode`, `clear_render_cache`,
  `freeze_track` and `unfreeze_track`.

## Parallel offline rendering

Offline rendering is parallelised across bounded `OfflineAudioContext`
instances. Web Audio is not exposed in Web Workers, so the chunk DSP cannot be
moved into a worker; Chromium renders each offline context on its own native
audio render thread, which is where the real speed-up comes from. Graph
construction stays on the main thread but is a small fraction of a bounce next
to the native DSP pass.

- **Bounded scheduler.** `src/audio/ParallelRender.ts` provides a deterministic
  bounded task pool (`runBoundedTasks` / `renderSectionsInParallel` /
  `renderSectionsStreaming`), chunk planning (`planRenderRangeChunks`),
  hardware-aware concurrency (`resolveRenderConcurrency`) and a streaming
  stitcher (`SectionStitcher`). It has no AudioContext dependency at import
  time and is covered by Node unit tests.
- **Concurrency budget.** One core is reserved for the Spotify
  renderer/UI; the default cap is 4 concurrent contexts
  (`min(4, hardwareConcurrency - 1)`). While Spotify is playing live audio the
  budget is halved (max 2) so offline DSP cannot starve the real-time thread.
  A caller can request a lower limit with the `concurrency` option.
- **Performance cache renders.** The Render button (`full` or `sections` mode)
  now renders missing ranges through `renderSectionsStreaming` with the bounded
  pool. Each completed chunk is written to the render cache and released
  immediately, so peak memory is bounded by the number of in-flight chunks, not
  by song length. When parallel contexts are available, long full renders
  without multi-sample clips are split at 64 s and coalesced into at most 32 s
  passes. Projects with clips keep the existing 120 s coalescing (and an
  unsplit full render below 300 s) so parallel rendering does not place new
  segment seams inside a clip; they still parallelise section-mode passes.
- **Master bounces.** `renderMasterMix()` splits ranges longer than 45 s into
  pre-master chunks (target 45 s, at least twice the FX tail), renders them in
  parallel, stitches them, and applies the master strip/limiter exactly once
  over the whole timeline. This keeps limiter behaviour continuous. Chunk
  boundaries are moved out of multi-sample clips so a crossing clip is rendered
  by one chunk and never doubled in the overlap. Ranges longer than 360 s (or
  chunks dominated by a very long clip) fall back to the single-context path as
  a memory guard.
- **Deterministic stitching.** Chunk main bodies are copied on an exact
  beat→frame grid (`round(beats * 60 / bpm * sampleRate)`); overlapping FX tails
  are added in beat order at `finish()`. The output therefore does not depend on
  which chunk finished first and is bit-identical between runs (it is not
  bit-identical to a single-context render, because independent chunks start
  with fresh dynamics/FX state; measured integrated-loudness parity is within
  0.1 dB). Chunk boundaries, BPM/swing/automation, bus routing, sends and tails
  are preserved; only the whole-song master pass is shared.
- **Cancellation and fallback.** Cancel aborts scheduling of new chunks,
  lets in-flight contexts drain (they cannot be interrupted mid-render), and
  keeps completed cache sections. If a parallel pass fails (for example an
  offline-context allocation failure), the unfinished chunks are retried
  sequentially through the same renderer; `onParallelFallback` reports the
  reason. When `OfflineAudioContext` is unavailable the concurrency budget is 1,
  which is exactly the previous sequential path.
- **Limits.** As with the existing chunked cache, a sustained note/clip or
  reverb tail longer than `chunk duration + tailSeconds` is truncated at the
  chunk boundary, and per-chunk dynamics state (track compressor / sidechain
  ducking) restarts at each boundary. Master-bounce chunks are therefore kept
  long (45 s+) and the whole-song limiter is applied once after stitching.
  Chunked master bounces are limited to ranges up to 6 minutes; longer exports
  use one context.

Measured in the headless Firefox render harness, a 4-bar 3-track render split
into two chunks matches the sequential master length exactly with a 0.09 dB
integrated-loudness difference; that 8-second micro-render took 137 ms
sequentially and 108 ms in parallel (1.27×), because graph setup and the final
master pass dominate at that length. The win grows with song length: on an
8-core host a multi-chunk performance cache or a long master bounce is expected
to land around 3–3.5×; on a 4-core host at least a 2× ceiling (one core
reserved, 2–3 contexts).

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
