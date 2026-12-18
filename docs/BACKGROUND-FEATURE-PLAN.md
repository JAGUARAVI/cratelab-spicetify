# Background feature plan — Spotify-native CrateLab

Status: delivered in the complete-roadmap integration (C1–C8; see
`docs/COMPLETE-SPOTIFY-PLAN.md`). The custom Rust audio backend, native plugin
host, driver-level I/O and native desktop bridge are **not** part of this plan.
CrateLab stays a Spicetify/Spotify Web Audio product.

## Completion status

1. Auto-Tune DSP/UI, neural research harness, tempo map and persistent cache: shipped.
2. Granular sampler/FX, sample tools, multisample mapping: shipped.
3. Instruments, MIDI/MPE/controller presets: shipped (sampled bass/pad packs remain content dependencies).
4. Composition, patterns/scenes, routing/VCAs/PDC, automation/modulation: shipped.
5. Dynamics/creative FX, sample intelligence, delivery formats, takes/comping, notation/video/multichannel/loops: shipped.
6. Remaining documented limits: MP3 encoder licensing, automatic audio clip warping, Atmos certification (out of scope).

## Spotify-native roadmap

### Sound and sample manipulation
- Auto-Tune: live monophonic FX + offline TD-PSOLA studio correction + MIDI
  scale-snap and MIDI target notes.
- Neural Auto-Tune research: ONNX/WebGPU pitch-conditioned source-filter or
  diffusion/flow correction, evaluated against the DSP baseline; offline first,
  no native backend.
- Granular engine: grain size, spray, position, pitch, reverse, window shape,
  scan modes; granular FX and sampler mode.
- Formant/time/pitch tools: PSOLA, WSOLA, phase-vocoder stretch and formant
  shift; non-destructive editor commands.
- Multisample mapping: velocity layers, round robin, key/velocity zones, loop
  points/crossfade, drum layering, pad/chord performance.
- Sample intelligence: BPM/key detection, audio-to-MIDI, slice-to-MIDI, groove
  extraction, similarity/tagging.

### Instruments and MIDI
- More built-in instruments: wavetable, granular, deeper FM, keys, bass, pads,
  plucked strings, mallet and world-flavoured engines using real licensed
  library content.
- MIDI: scale snap/autotune, MPE/aftertouch, CC mapping/learn, controller
  presets, MIDI clock where browser APIs permit, target-note sidechain.
- Arpeggiator, strum, probability, ratchet/flam, note repeat, humanize, groove
  templates and advanced quantize.

### Workflow and arrangement
- Pattern library, pattern clips and scenes/clip launcher.
- Group buses, VCAs, routing matrix and delay compensation inside the existing
  Web Audio mixer.
- Tempo/meter maps, automation recording, macro controls and modulation matrix.
- Track folders, take lanes/comping for recorded/captured audio, clip envelopes
  and crossfades.
- Melodyne-style offline note editing is out of scope until the neural phase;
  monophonic audio correction is the near-term target.

### Mixing and delivery
- Dynamic EQ, multiband compression, transient shaper, de-esser, gate/expander.
- Convolution reverb, tape/console, amp simulation, bitcrusher, vocoder,
  spectral/granular FX.
- Spectrum/phase/mid-side metering.
- FLAC/MP3/OGG/AAC export via real browser/WASM encoders if licensing and size
  permit; otherwise WAV + documented limitation. No native ffmpeg requirement.
- Better export presets, dithering and metadata.

### UI / sessions
- Retain the current DAW shell, persistent session files, render cache and
  hybrid playback.
- Auto-Tune tuner/pitch graph, preset browser and accessible controls.
- Continue responsive container-query layout work.

## Explicitly out of scope

- Custom Rust audio backend or native audio engine.
- VST3/AU/CLAP hosting and native plugin GUIs.
- ASIO/CoreAudio/WASAPI device selection or driver-level monitoring.
- Dolby Atmos certification/encoding.
- Cloud collaboration, accounts, remote multiplayer and hosted sample
  marketplaces.
- The abandoned 15-worktree Rust expansion plan in
  `docs/PRODUCTION-EXPANSION-PLAN.md` (archived; W12 sampler work is preserved
  as `feature/production-sampler` for later cherry-picking).

## Work discipline

- One feature per worktree; no live app reloads while the user is producing.
- No mock/dummy/TODO/placeholder/synthetic product data.
- Every feature needs tests, typecheck/build, persistence/undo where relevant,
  and a documented limitation if Web Audio cannot do it natively.
- Merge into `main` only after review and full regression tests; install/reload
  only when the user is not actively playing.
