# Complete Spotify-native CrateLab plan

Goal: finish the remaining Spotify/Web Audio roadmap. No Rust/native audio
backend, no VST/CLAP/native plugin host, no cloud collaboration. Preserve the
current autotune, tempo-map, persistent-cache, hybrid-render and session work.

## Source material

- `docs/BACKGROUND-FEATURE-PLAN.md` — roadmap.
- Preserved WIP branches for patterns, routing, composition, dynamics,
  creative FX, instruments, pro extras and tempo automation.
- `feature/production-sampler` (complete multisample/drum-layering work).
- Current `main`: autotune, neural research, tempo map, persistent cache.

## Workstreams

### C1 — Sampler, granular and sample manipulation — implemented
Worktree `sampler`, branch `feature/complete-sampler`.
- Merged/ported `feature/production-sampler` (f5e6ddf) onto current main
  (multisample velocity layers, round robin, zones, loop/crossfade, per-slice
  filter/LFO, drum layering, pad/chord sets, SFZ/JSON mapping) and resolved the
  tempo-map/autotune/UI conflicts in favour of both features.
- Real granular sampler/FX mode: grain size, overlap, spray, position, pitch
  and pitch spray, reverse, window shape, fixed/scan/cloud modes, per-grain pan
  and scan speed. Live playback, bounce and stems share one grain scheduler.
- Offline WSOLA and phase-vocoder time-stretch, pitch shift, formant shift,
  resample/dither and a non-destructive command stack, with a Sample tools UI.
- Tests cover mapping/layers/round robin, granular timing/level/pan/scan,
  stretch duration/pitch, formant centroid, persistence, live/offline render and
  real UI. See `docs/GRANULAR.md`, `docs/SAMPLE-TOOLS.md`,
  `docs/SAMPLER-MAPPING.md`.

### C2 — Patterns, scenes and routing — implemented
Worktree `patterns-routing`, branch `feature/complete-patterns-routing`.
- Rescue/port patterns/scenes/clip launcher from the preserved WIP branch.
- Rescue/port group buses, VCAs, routing matrix, multi-out, parallel chains,
  solo/mute propagation and delay compensation.
- Ensure old projects load, patterns and routes persist, live/offline parity.

### C3 — Composition and automation recording — implemented
Worktree `composition-automation`, branch `feature/complete-composition-automation`.
- Chord track/generator/detection, arp, strum, note repeat, probability,
  ratchet/flam, humanize, per-note swing, advanced quantize, groove templates.
- Automation write/latch/touch recording, automation clips, trim/read modes,
  macro knobs, parameter links and modulation matrix.
- Integrate with the new tempo map and patterns.

### C4 — Dynamics, metering and creative FX — implemented
Worktree `dynamics-fx`, branch `feature/complete-dynamics-fx`.
Status: complete on the branch — see `docs/DYNAMICS.md` and
`docs/CREATIVE-FX.md`; verified with typecheck/build/unit/browser render,
creative live/offline parity, licence audit and benchmark gates.
- Dynamic EQ, multiband comp, transient shaper, de-esser, gate/expander,
  advanced limiter/mastering.
- Spectrum, phase correlation, mid/side, dynamic-range and per-band metering.
- Convolution reverb with real IRs, tape/console, amp sim, bitcrusher, vocoder,
  pitch correction, spectral/granular FX.
- Node graph, mixer, automation, presets and offline render tests.

### C5 — Instruments, MIDI and controllers — implemented
Worktree `instruments-midi`, branch `feature/complete-instruments-midi`.
- Rescue/port instrument engine/content WIP: wavetable, granular, FM, real
  licensed multisampled keys/bass/pads/strings/brass/guitar/world content.
- MIDI CC learn/mapping, MPE/aftertouch, controller presets, MIDI monitor,
  clock/external sync where Web MIDI permits.
- Instrument browser, preset management, macro mapping.

### C6 — Sample intelligence and delivery — implemented
Worktree `analysis-export`, branch `feature/complete-analysis-export`.
- BPM/beat-grid/key detection for arbitrary samples, audio-to-MIDI,
  slice-to-MIDI, similarity/tagging/duplicates, auto-collections.
- Real export formats: FLAC/MP3/OGG/AAC/WAV via browser/WASM encoders where
  licensing permits; dither/noise shaping, metadata, export presets, batch
  naming. No native ffmpeg requirement.
- UI/analysis panel/export dialog, fixture accuracy tests.

### C7 — Take lanes, comping and arrangement depth — implemented
Worktree `takes-comping`, branch `feature/complete-takes-comping`.
- Track folders, take lanes, comping, crossfades, clip envelopes, region gain,
  ripple editing for captured/recorded audio and sample clips.
- Audio capture/import into editable takes where browser recording permits.
- Persistence/undo, live/offline parity.

### C8 — Notation, video, multichannel and pro extras — implemented
Worktree `pro-extras`, branch `feature/complete-pro-extras`.
- Rescue/port pro-extras WIP: score/notation view/editor with MIDI round-trip,
  video import/sync, multichannel/ambisonic WAV export, local loop library.
- Controller integration presets and remaining pro workflow gaps.
- Document no proprietary Atmos certification.
- Status: landed on `feature/complete-pro-extras`; see `docs/PRO-EXTRAS.md`.

## Rules

- Preserve current main features: autotune, tempo map, render cache, sessions,
  responsive UI.
- Real implementations only; no mock/dummy/TODO/placeholder/synthetic content.
- No install:spicetify, Spotify reload/restart, hub or live-session writes.
- Build/test only in worktrees.
- Commit to each branch with detailed reports.

## Integration — complete

All workstreams are merged on `feature/complete-integration` and verified with
typecheck, build, unit/integration/library/multisample/instrument tests,
browser render, creative live/offline parity, autotune, UI, UX, QA, strict
licence audit and benchmark budgets. Documented limitations: MP3 export is not
bundled (no licence-compatible browser encoder), audio clips are not auto-warped
to the tempo map, dedicated sampled bass/pad libraries are content dependencies,
Dolby Atmos certification/encoding is unavailable, and neural Auto-Tune remains
research-only behind a default-off flag. Install/reload only when the user
permits.
