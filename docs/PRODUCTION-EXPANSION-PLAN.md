> **ARCHIVED / NOT ACTIVE:** The custom Rust backend, native plugin hosting and native audio bridge are not part of the current CrateLab roadmap. See `docs/BACKGROUND-FEATURE-PLAN.md` for the Spotify-native plan. Preserve this document for historical/reference only.

# CrateLab production-DAW expansion plan (Rust-first)

Status: active parallel implementation plan.

Goal: close the full DAW/sample-tool feature gap identified in the audit,
excluding cloud collaboration, using a Rust native bridge for everything the
Chromium/CEF sandbox cannot do. Built-in Web Audio remains the live path for the
existing sampler/synth/FX until a feature explicitly requires the native engine.

Read first: `docs/RUST-BRIDGE.md`.

## Non-negotiable rules

- Real implementations only. No mock, dummy, placeholder, TODO, synthetic
  content presented as a real instrument, or no-op UI.
- Each workstream must typecheck, build, pass its tests and add new tests for
  the state/DSP/UI it adds.
- Work only in the assigned worktree. Never touch the live app, Spotify, the
  hub, `/home/jaguar/CrateLabSessions`, or the main worktree.
- Never run `npm run install:spicetify`.
- Keep shared-file edits narrow. Prefer new crates/modules/components.
- Rust audio callbacks follow the real-time rules in `docs/RUST-BRIDGE.md`.
- Native-only features must fail with a real typed error when the bridge/device
  is missing; no silent fallback that pretends the feature ran.
- No cloud collaboration, accounts, remote multiplayer or hosted sample
  marketplace.

## Worktrees

`/mnt/shared/Production/Project0-worktrees/<workstream>`

Branches: `feature/production-<workstream>`, based on `main` after this plan.

## Workstreams

### W1 — Rust bridge daemon, protocol, Spotify capture and packaging

Path/branch: `rust-bridge` / `feature/production-rust-bridge`

- Rust workspace, `cratelab-bridge` binary, axum HTTP/WS server, typed protocol,
  localhost auth/CORS, capabilities/health, config, tracing, graceful shutdown.
- Port Spotify PipeWire/Pulse capture and feedback-free null-sink live-FX routing
  into Rust; preserve Spicetify metadata/transport integration.
- Keep Node hub/MCP compatible: native endpoints proxied/available, no audio
  through Node.
- Build/install scripts, systemd/user service, restart policy, logs, benchmark
  harness `docs/RUST-BENCH.md`.

Acceptance: real capture produces valid 48k stereo WAV/PCM; routing restores
cleanly; API parity tests; process survives device/hub errors; CI builds release.

### W2 — Rust real-time audio engine, multitrack recording and comping

Path/branch: `rust-audio` / `feature/production-rust-audio`

- cpal device enumeration, multi-channel capture/playback, monitor path, clock,
  transport, preallocated graph and lock-free command/event rings.
- Record takes, punch/loop record, input latency calibration, take lanes and
  comping; assets into the existing session/asset store.
- UI: audio track lane, record arm, punch, take comping, monitoring.
- Offline/live parity and device-loss recovery.

Acceptance: record real input, comp two takes, monitor with measured offset,
persist/reload, bounce identical; RT callback allocation-free tests/bench.

### W3 — Rust time-stretch, pitch/warp and audio editor DSP

Path/branch: `rust-dsp` / `feature/production-rust-dsp`

- Rust WSOLA/phase-vocoder time-stretch, independent pitch/formant shift,
  resampling, warp markers, beat grid.
- Non-destructive editor DSP: trim/crop, normalize, DC removal, fades,
  zero-crossing, resample, bit-depth, dither, reverse, silence, de-click,
  de-noise, spectral attenuation.
- UI: warp editor + selection waveform editor with undo/redo and A/B preview.
- Integrate with render cache, freeze and offline bounce.

Acceptance: 50–200% stretch with stable pitch, ±24 semitone shift with stable
duration, DSP quality/level tests, editor operations measurable and undoable.

### W4 — Rust plugin host, native MIDI, MPE, clock and Ableton Link

Path/branch: `rust-plugins` / `feature/production-rust-plugins`

- CLAP host and VST3 host (AU on macOS only), out-of-process scan/host, crash
  recovery, parameter discovery/automation/state, editor window hook.
- WAM/AudioWorklet host for web-native plugins.
- Native MIDI via `midir`, Web MIDI mapping/learn, CC, MPE/aftertouch,
  controller presets, MIDI clock and Ableton Link; 24/48 PPQ scheduling.
- UI: plugin browser, mapping/learn panel, MIDI monitor, controller presets.

Acceptance: real CLAP/VST3 plugin scans/loads/automates/renders; unavailable
format returns a precise host error; native MIDI learn and clock pass tests.

### W5 — Rust analysis, audio-to-MIDI, BPM/key and native encoders

Path/branch: `rust-analysis` / `feature/production-rust-analysis`

- BPM/beat-grid/key detection, monophonic/percussion audio-to-MIDI,
  slice-to-MIDI, groove extraction, MFCC similarity/tagging/duplicate detection.
- WAV/FLAC/MP3/AAC/OGG encoders, dither/noise shaping, metadata, export presets,
  batch naming, true-peak safety.
- UI: analysis panel, detection overlays, sample collections, export dialog.
- CLI + HTTP endpoints + JS client; fixture/tolerance tests.

Acceptance: measured BPM/key/note accuracy on fixtures; exported files decode
and match masters; metadata readable; no fake analysis values.

### W6 — Pattern library, pattern clips, scenes and clip launcher

Path/branch: `patterns` / `feature/production-patterns`

- Multiple named patterns per track, library, duplicate/rename/delete, pattern
  clips, pattern automation and per-clip overrides.
- Scene/clip launcher, quantized launch/stop, follow actions, performance mode.
- Migration of existing single-pattern sessions.
- MCP/UI/persistence integration.

Acceptance: old projects load unchanged; patterns/scenes persist and play;
launch timing sample-accurate live and offline; UI tests.

### W7 — Group buses, VCAs, routing matrix and delay compensation

Path/branch: `routing` / `feature/production-routing`

- Nested group buses, VCAs, multi-out instruments, parallel chains, routing
  matrix, solo/mute propagation, gain staging and bus meters.
- Plugin/process delay compensation in live and offline paths.
- MCP support and persistence.

Acceptance: stems sum correctly through nested groups; PDC phase-alignment
tests; live/offline parity.

### W8 — Tempo/meter maps, automation recording and macro modulation

Path/branch: `tempo-automation` / `feature/production-tempo-automation`

- Tempo automation/ramps/steps, multiple time signatures, marker-driven changes.
- Automation write/latch/touch, automation clips, trim/read modes.
- Macro knobs, parameter links, modulation matrix.
- Migration of static tempo/meter projects.

Acceptance: beat/time conversion aligns audio/MIDI/transport/offline; recorded
automation matches drawn envelope; undo/redo and persistence.

### W9 — Composition tools and advanced groove editing

Path/branch: `composition` / `feature/production-composition`

- Chord track/generator/detection, chord sets/pad perform.
- Arpeggiator, strum, note repeat, probability, ratchet/flam, humanize,
  per-note swing, advanced quantize, groove extraction/application.
- Scale/chord-aware piano roll and step tools.

Acceptance: deterministic/undoable generation; groove round-trip; offline render
matches; UI tests.

### W10 — Dynamics, EQ, mastering FX and metering

Path/branch: `dynamics` / `feature/production-dynamics`

- Dynamic EQ, multiband compressor, transient shaper, de-esser, gate/expander,
  advanced limiter and mastering chain.
- Spectrum analyzer, phase correlation, mid/side, dynamic range, per-band meters.
- Node graph/mixer/master/automation integration.

Acceptance: gain-reduction/crossover/true-peak DSP tests; isolated meter
components; no mixer re-render at meter rate.

### W11 — Creative FX, convolution, pitch correction, granular and spectral

Path/branch: `creative-fx` / `feature/production-creative-fx`

- Convolution reverb with real IRs, tape/console saturation, amp simulation,
  bitcrusher, vocoder, pitch correction, granular and spectral FX.
- Node definitions, presets, parameter UI, automation and offline render.
- Rust DSP for heavy effects where real-time Web Audio is insufficient.

Acceptance: each effect has measurable tests; real IR assets; pitch correction
reports detected/corrected pitch; no bypass/no-op paths.

### W12 — Multisample mapping, drum layering and pad performance

Path/branch: `sampler` / `feature/production-sampler`

- Velocity layers, round robin, key/velocity zones, loop points, crossfade
  looping, per-slice filter/LFO/modulation, sample start/end modulation.
- Drum layering, choke groups, pad performance/chord sets, slice-to-pad.
- Mapping editor/persistence; streaming for large libraries via Rust when needed.

Acceptance: correct layer/round robin per key/velocity; loops/modulation survive
playback/bounce; import/export mapping.

### W13 — Instrument content and instrument engine expansion

Path/branch: `instruments` / `feature/production-instruments`

- Real licensed multisampled instruments already available in the sample
  library: piano, strings, brass, guitars, world.
- Wavetable, granular and deeper FM engines; preset browser and macro mapping.
- Integration with W12 mapping and W4 plugin host.

Acceptance: every instrument uses real assets, not synthetic stand-ins; render
tests for each engine/preset; memory/streaming budget.

### W14 — Audio editor, analysis and export UIs integration

Path/branch: `audio-ui` / `feature/production-audio-ui`

- Complete UI for W3 editor/warp, W5 analysis/collections/export, W1 bridge
  status/devices, W2 takes/comping, with clear native-offline states.
- Drag/drop, keyboard, accessibility, undo/redo, progress/error surfaces.
- MCP tool descriptions and command palette actions.

Acceptance: every native feature is reachable from UI without dev tools; UI
tests; offline bridge error states; no hidden fake controls.

### W15 — Notation, video sync, multichannel/ambisonic and pro extras

Path/branch: `pro-extras` / `feature/production-pro-extras`

- Score/notation view/editor with MIDI round-trip.
- Video import, frame-accurate transport sync, offset/scrub and export hook.
- Multichannel/ambisonic WAV export and channel metadata; document that
  proprietary Dolby Atmos certification/encoding is unavailable.
- Local loop library management, controller integration presets and any pro
  workflow leftovers.

Acceptance: notation round-trips; video stays synced through seek/play;
multichannel files have correct masks and decode; no Atmos claim.

## Review groups

- R1: W1, W2, W3
- R2: W4, W5, W6
- R3: W7, W8, W9
- R4: W10, W11, W12
- R5: W13, W14, W15

Reviewers run full tests in each worktree, audit for mocks/shortcuts, verify
real devices/plugins/assets, check merge risk and produce a blocker report.

## Merge order

1. W1 Rust workspace/daemon
2. W2, W3, W4, W5 Rust engines
3. W12/W13 sampler/instruments
4. W7/W8/W9 workflow core
5. W6/W10/W11/W14/W15 UI/FX/extras
6. Integration fixes, full suite, live smoke, benchmark report.

## Coverage

The 15 workstreams cover recording/comping, time-stretch/warp, audio editor,
patterns/scenes, MIDI/MPE/clock/controllers, routing/PDC, exports, tempo/meter
maps, automation/macros, composition/groove, analysis/audio-to-MIDI/BPM/key,
dynamics/mastering/metering, creative FX/pitch/granular/spectral, multisample
mapping/drum layering/pad performance, instruments/plugins, notation/video/
multichannel, and the Rust bridge that makes native features possible.

Cloud collaboration is explicitly excluded.
