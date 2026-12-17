# CrateLab production-DAW expansion plan

Status: active parallel implementation plan.

Goal: close every production, arrangement, mixing, sampling, instrument, MIDI,
delivery and pro-workflow gap identified in the DAW/sample-tool audit, excluding
cloud collaboration. Work is split into independent worktrees so 10+ agents can
implement in parallel.

## Non-negotiable rules

- Real implementations only. No mock, dummy, placeholder, TODO, lorem, generated
  fake metadata, synthetic audio content presented as a real instrument, or
  no-op UI.
- Every workstream must build, typecheck, pass its tests and include new tests
  for the DSP/state/UI it adds.
- Work only inside the assigned worktree. Do not touch the live app install,
  Spotify, the hub, `/home/jaguar/CrateLabSessions`, or the main worktree.
- Do not run `npm run install:spicetify`.
- Prefer new modules and narrowly scoped integration. Avoid broad refactors of
  shared files that other workstreams also need.
- If a capability needs the local bridge (native audio I/O, external plugins,
  heavy analysis, encoders), implement the bridge service and the client
  protocol end to end. It is acceptable for the browser UI to depend on the
  bridge being online, but it must fail clearly when offline.
- Platform limitations must be documented with a real fallback, not stubbed.
- Do not implement cloud collaboration, accounts, remote multiplayer, or a
  hosted sample marketplace.

## Architecture constraints

- CrateLab runs in Spotify's Chromium/CEF shell. Web Audio, AudioWorklet, WASM,
  Web MIDI, MediaRecorder and getUserMedia are available.
- Native device drivers (ASIO, CoreAudio, WASAPI), VST/AU/CLAP loading and
  proprietary Atmos encoding are not available directly to the browser. These
  are handled by a local bridge where possible.
- The existing bridge process (`bridge/audio-capture-server.mjs` and related
  helpers) is the integration point for native I/O, external plugin hosting,
  encoder processes and heavy offline analysis.
- The session store, asset registry, DAW transport and render cache are the
  source of truth for persistence. New features must integrate with them.

## Worktrees and branches

All worktrees live under:

`/mnt/shared/Production/Project0-worktrees/<workstream>`

Branches: `feature/production-<workstream>`

Base: `main` at the commit containing this plan.

## Workstreams

### W1 — Multitrack audio recording, takes and comping

Branch/worktree: `feature/production-recording`, `recording`

Scope:
- Record microphone/line/instrument input into dedicated audio tracks or the
  existing sampler/audio-clip system with real assets.
- Input selection, record arm, monitoring, count-in, punch-in/out, loop record,
  take lanes, take naming, comping and crossfades.
- Latency calibration and recorded-region offset.
- Bridge-backed multichannel recording when browser input is insufficient.
- Waveform display, undo/redo and session/asset persistence.

Acceptance:
- Record a real input stream, see it as a take, comp two takes, undo/redo.
- Recorded audio survives save/load and offline bounce.
- Tests cover take model, comp resolution, punch math and latency offset.

### W2 — Time-stretch, independent pitch-shift and warp markers

Branch/worktree: `feature/production-warp`, `warp`

Scope:
- High-quality offline and realtime time-stretch (WSOLA/phase vocoder or
  equivalent) with transient handling.
- Independent pitch shift with optional formant preservation.
- Warp markers/beat grid on audio clips, per-clip stretch mode and pitch.
- Realtime playback integration and render-cache/freeze integration.
- Expose values in MCP and UI; tests for duration/pitch/level parity.

Acceptance:
- 50–200% stretch without pitch change; ±24 semitone shift without duration
  change; warp markers survive save/load and cached playback.
- DSP tests measure duration, pitch and peak sanity.

### W3 — Non-destructive audio editor and repair suite

Branch/worktree: `feature/production-audio-editor`, `audio-editor`

Scope:
- Selection-based waveform editor with trim, crop, normalize, DC offset removal,
  fade in/out, zero-crossing snap, resample, bit-depth conversion, dither,
  reverse, silence removal.
- Spectral repair primitives: de-click, de-noise, spectral attenuation,
  de-esser (shared with W11 where appropriate), pitch-correction hook.
- Non-destructive command history; save as new asset or replace with undo.
- Real waveform/selection UI and preview.

Acceptance:
- Every operation has measurable DSP tests and undo/redo.
- Edited assets reload correctly and bounce identically.

### W4 — Pattern/clip library, scenes and clip launcher

Branch/worktree: `feature/production-patterns`, `patterns`

Scope:
- Multiple named patterns per instrument track, pattern library, duplicate/
  rename/delete, pattern clips on the arrangement.
- Pattern automation and per-clip overrides.
- Scene/clip launcher with quantized launch, stop, follow actions and
  performance mode.
- Migration of existing single-pattern projects.

Acceptance:
- Existing projects load unchanged; new patterns persist and play.
- Launch/stop timing is sample-accurate in live and offline playback.
- UI tests cover pattern selection, duplication and scene launch.

### W5 — MIDI learn, CC mapping, MPE, clock and controllers

Branch/worktree: `feature/production-midi`, `midi`

Scope:
- Web MIDI device discovery, channel/CC/note learn, mapping persistence.
- Controller presets (generic, keyboard, pad, control surface), parameter
  takeover and feedback.
- MPE/aftertouch per-note support through the synth and transport.
- MIDI clock send/receive, start/stop/continue, song-position pointer and
  external sync; bridge fallback for tighter clocking.
- MIDI monitor and mapping UI.

Acceptance:
- A real/virtual MIDI device can learn a control and move a plugin/DAW
  parameter; mapping survives reload.
- Clock messages schedule transport without drift in tests.

### W6 — Group buses, VCAs, routing matrix and delay compensation

Branch/worktree: `feature/production-routing`, `routing`

Scope:
- Group buses and nested buses, VCAs, multi-out instrument routing, parallel
  chains and a routing matrix UI.
- Plugin/process delay compensation across live and offline paths.
- Solo/mute propagation, gain-staging, bus meters and routing persistence.
- MCP support for creating/editing groups and routes.

Acceptance:
- Offline and live renders phase-align; stems sum correctly through groups.
- PDC tests cover mixed-latency chains and nested buses.

### W7 — Delivery formats, dithering, metadata and export presets

Branch/worktree: `feature/production-export`, `export`

Scope:
- MP3, FLAC, AAC/OGG and WAV encoding through a real encoder.
- Bit-depth/sample-rate selection, dither/noise shaping, true-peak safety.
- ID3/Vorbis/FLAC metadata, ISRC, artwork hook, master/stem/range presets.
- Batch export and file naming templates; offline integrity tests.

Acceptance:
- Exported files decode to valid audio and match the master within tolerance.
- Metadata is readable; no fake encoder paths.

### W8 — Tempo/meter maps, automation recording and macros

Branch/worktree: `feature/production-tempo-automation`, `tempo-automation`

Scope:
- Tempo map/automation curve with ramps and steps; multiple time-signature
  changes; marker-driven meter/tempo changes.
- Automation write/latch/touch recording, automation clips, trim/read modes.
- Macro controls, parameter links and a modulation matrix.
- Migration of static BPM/meter projects; tests for beat/time conversion.

Acceptance:
- Tempo/meter changes align audio, MIDI, transport and offline render.
- Live automation recording produces the same curve as a drawn envelope.

### W9 — Composition tools and advanced groove editing

Branch/worktree: `feature/production-composition`, `composition`

Scope:
- Chord track/generator, chord detection from notes, chord sets/pad perform.
- Arpeggiator, strum, note repeat, probability, ratchet/flam, humanize,
  per-note swing and advanced quantize/groove extraction.
- Scale/chord-aware editing and progression tools.
- UI in piano roll/step sequencer/pattern tools.

Acceptance:
- Generated/edited notes are deterministic and undoable.
- Groove extraction/application round-trips and offline render matches.

### W10 — Audio-to-MIDI, slice-to-MIDI, BPM/key detection and sample intelligence

Branch/worktree: `feature/production-analysis`, `analysis`

Scope:
- BPM/beat-grid and key detection for arbitrary samples.
- Audio-to-MIDI (monophonic + percussion), slice-to-MIDI, groove extraction.
- Sample similarity/tagging/organization (MFCC/feature search), duplicate
  detection and useful auto-collections.
- Real analysis UI and library integration.

Acceptance:
- Detected BPM/key/notes pass fixture-based tolerance tests.
- Analysis results persist with assets and are exposed via MCP.

### W11 — Dynamics, EQ, mastering FX and metering

Branch/worktree: `feature/production-dynamics`, `dynamics`

Scope:
- Dynamic EQ, multiband compressor, transient shaper, de-esser, gate/expander,
  advanced limiter and mastering chain.
- Spectrum analyzer, phase correlation, mid/side, dynamic-range and per-band
  metering.
- Integration into mixer strips, master and node graph.

Acceptance:
- DSP tests for gain reduction, crossover isolation and limiter true peak.
- Metering components render without re-rendering the mixer tree.

### W12 — Creative FX, pitch correction, granular and spectral processing

Branch/worktree: `feature/production-creative-fx`, `creative-fx`

Scope:
- Convolution reverb with real impulse responses, tape/console saturation, amp
  simulation, bitcrusher, vocoder, pitch correction, granular and spectral FX.
- Node definitions, presets, parameter UI, automation targets and offline
  render support.

Acceptance:
- Each effect has measurable tests and no bypass/no-op paths.
- Convolution reverb works with real IR assets; pitch correction reports
  detected pitch and correction amount.

### W13 — Multisample mapping, drum layering and pad performance

Branch/worktree: `feature/production-sampler`, `sampler`

Scope:
- Velocity layers, round robin, key/velocity zones, loop points, crossfade
  looping, per-slice filter/LFO/modulation and sample start/end modulation.
- Drum layering, choke groups, pad performance/chord sets and slice-to-pad.
- Instrument mapping editor and persistence.

Acceptance:
- Mapping plays correct layer/round robin at each velocity/key.
- Loop/crossfade and per-slice modulation survive playback and bounce.

### W14 — Plugin hosting, native bridge and instrument expansion

Branch/worktree: `feature/production-plugins`, `plugins`

Scope:
- WAM/AudioWorklet plugin host for web-native instruments/effects.
- Local bridge host for VST3/AU/CLAP-compatible plugins (scan, load, parameter
  automation, audio streaming, offline render); if a particular native format
  is unavailable on the host, fail honestly and document it.
- Multisampled instrument engine with real licensed samples already available
  in the library: piano, strings, brass, guitars, world instruments, wavetable/
  granular/FM instruments.
- Instrument browser, preset management and state persistence.

Acceptance:
- A real external plugin can be scanned, loaded, automated and rendered, or the
  bridge reports a specific unsupported-host error.
- Instrument presets use real sample assets and pass render tests.

### W15 — Notation, video sync, multichannel/ambisonic export and pro extras

Branch/worktree: `feature/production-pro-extras`, `pro-extras`

Scope:
- Score/notation view with editing and MIDI export.
- Video import, transport sync, frame-accurate offset and video export hook.
- Multichannel/ambisonic WAV export and channel layout metadata; document the
  absence of proprietary Atmos encoding.
- Controller integration presets and local loop-library/macro performance tools.
- Any remaining pro workflow gaps not covered above.

Acceptance:
- Notation round-trips from MIDI; video remains synced through seek/play;
  multichannel files have correct channel masks and decode.

## Review groups

Each review agent covers three implementation workstreams:

- R1: W1, W2, W3
- R2: W4, W5, W6
- R3: W7, W8, W9
- R4: W10, W11, W12
- R5: W13, W14, W15

Reviewers run the full suite in each worktree, inspect for shortcuts/mocks,
verify acceptance criteria and external data is real, check merge risk, and
produce a blocker report.

## Merge order

1. W2, W3, W7, W10, W11, W12 (mostly new DSP modules)
2. W13, W14, W15 (instruments/plugins/extras)
3. W1, W4, W5, W6 (large shared workflow models)
4. W8, W9 (transport/composition shared state)
5. Integration fixes, full test suite, live smoke.

Conflicts in shared files are resolved by the integrator; workstreams must keep
their integration diff small and document every shared-file edit.

## Coverage map

This plan covers all audit gaps:

- recording, monitoring, takes, comping, punch, latency → W1
- time-stretch, pitch, warp, key lock → W2
- trim, normalize, DC, fades, zero-cross, resample, dither, spectral repair → W3
- patterns, pattern library, scenes, clip launcher → W4
- MIDI learn, CC, MPE, clock, controllers → W5
- groups, VCAs, matrix, multi-out, PDC → W6
- MP3/FLAC/AAC/OGG, dither, metadata, presets → W7
- tempo/meter maps, automation recording, macros/mod matrix → W8
- chords, arp, strum, probability, ratchet, groove, quantize → W9
- audio-to-MIDI, slice-to-MIDI, BPM/key detection, similarity → W10
- dynamic EQ, multiband, transient, de-esser, gate, limiter, metering → W11
- convolution, tape, amp, bitcrusher, vocoder, pitch correction, granular → W12
- velocity layers, round robin, zones, loops, per-slice modulation, drum layers → W13
- plugin hosting, multisampled instruments, wavetable/granular/FM → W14
- notation, video, multichannel/ambisonic, controller extras, loop library → W15
- cloud collaboration → explicitly out of scope
