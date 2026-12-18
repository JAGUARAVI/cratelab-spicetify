# Instruments: engines, real content, presets and macros

Status: implemented on `feature/complete-instruments-midi` (workstream C5).

CrateLab's synth tracks can host either NovaSynth or a library instrument. The
NovaSynth patch and sequencer notes stay intact when an instrument is assigned,
so switching back never loses work. Instruments render through the same
`DawTransport` live scheduler and `bounceArrangementToWav` offline path, and
the render-cache fingerprints include the engine/content version.

## Engines

| Engine | File | What it actually does |
| --- | --- | --- |
| Multi-sampled | `src/instruments/engine/sampled.ts` | Real key/velocity zones and round robins; root-note transposition, pre-baked loops, per-zone tune/pan/gain, filter and ADSR. |
| Wavetable | `src/instruments/engine/wavetable.ts` | Band-limited `PeriodicWave` frames built from harmonic tables, equal-power morph, stereo unison, sub/noise layers, filter envelope, LFO→position. |
| Granular | `src/instruments/engine/granular.ts` | Deterministic grain schedule over real recorded sources: size, density, spray, scan, pitch jitter, reverse, window shape, per-grain pan; grain count capped. |
| Six-operator FM | `src/instruments/engine/fm.ts` | Eight acyclic DX-style algorithms, per-operator ratio/level/ADSR/velocity/key-scale/detune/pan, real phase modulation through `frequency` inputs. |

All four share `engine/shared.ts` for envelopes, LFOs, seeded noise, macro
modulation and a per-voice expression stage (`detune`, `gain`, `timbre`). The
expression stage is what makes held MIDI notes, MPE pitch bend, aftertouch and
note-off work without re-triggering the voice.

## Real content (no fabricated recordings)

`src/instruments/content/audio/` contains **65 WAV files** (13.5 MiB) cut from
real CC0 1.0 recordings. Nothing in this folder is synthesized.

| Instrument | Source | Zones |
| --- | --- | --- |
| Upright Piano KW | [FreePats Upright Piano KW](https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html) | 8 keys × 2 velocity layers |
| Violin Section | [VSCO 2 CE](https://github.com/sgossner/VSCO-2-CE) | 5 keys × 2 layers, looped |
| Cello Section | VSCO 2 CE | 3 keys × 2 layers, looped |
| Trumpet | VSCO 2 CE | 4 keys × 2 layers, looped |
| French Horn | VSCO 2 CE | 4 keys × 2 layers, looped |
| Nylon Guitar | [FreePats Spanish Classical Guitar](https://freepats.zenvoid.org/Guitar/acoustic-guitar.html) | 5 keys, one-shot |
| Kalimba | [FreePats Kalimba](https://freepats.zenvoid.org/Ethnic/kalimba.html) | 4 keys × 2 round robins |
| Bagpipe | [FreePats Bagpipe](https://freepats.zenvoid.org/Ethnic/bagpipe.html) | 4 chanter notes, looped |

`scripts/build-instrument-content.py` reproduces the files from the original
libraries (documented download links in `content/README.md`). The converted WAVs
and `content/generated.ts` are committed, so building CrateLab never needs the
source libraries or Python. `content/provenance.json` records source file,
URL, author, licence, processing, loop points, duration and SHA-256 for each
file; `docs/audio-manifest.json` mirrors that list for the licence audit.

Keys/velocity are mapped to the nearest recorded root outside the recorded
range, so extreme notes transpose rather than going silent. They are still
transpositions of the nearest real recording, not newly "recorded" notes. If a
future licensed set is added, extend `SourceSpec` in the build script and the
provenance/manifest output; never add synthetic renderings under an instrument
name.

### Content coverage / dependencies

The preserved WIP and this workstream bundle real multi-sampled content for
**keys** (upright piano), **strings** (violin/cello sections), **brass**
(trumpet/French horn), **guitar** (nylon) and **world** (kalimba/bagpipe).
Dedicated real multi-sampled **bass** and **pad** libraries were not present in
the preserved WIP and no CC0 replacement was fabricated here: those roles are
served by the real synthesis engines (six-op FM sub/electric bass, wavetable
analog/vocal pads, granular textures) and NovaSynth. To add a licensed bass/pad
set safely, add its `SourceSpec` entries to `scripts/build-instrument-content.py`,
regenerate provenance/generated/manifest, and keep the same zone validation;
never fill the gap with synthesized recordings disguised as samples.

## Instruments and presets

- Catalogue: `src/instruments/definitions.ts` (13 instruments, 33 presets).
- Presets: `src/instruments/presets.ts`; user presets: `userPresets.ts`
  (validated, capped at 200, localStorage-backed).
- Browser: `src/ui/InstrumentBrowser.tsx` (family/engine filters, favourites,
  presets, provenance, content-ready state).
- Studio: `src/ui/InstrumentStudio.tsx` (piano roll, sample map, wavetable
  frames, FM operator/algorithms, grain scatter, macro mapping, mod matrix).
- Track panel: `src/ui/InstrumentTrackPanel.tsx` (NovaSynth ⇄ instrument).

Macro semantics: `InstrumentMacro.min/max` are **raw parameter units**;
`defaultValue`, preset `macros` and `TrackInstrumentState.macros` are **0..1
knob positions**. `resolveInstrument()` maps them with linear or exponential
curves after merging defaults, preset params and track edits, so a knob always
wins over the parameter it controls. Per-track `macroMap` can retarget a knob
without editing the instrument.

Preset/user/macro state is persisted with the session (`TrackInstrumentState`
under `DawTrack.instrument`) and sanitised on load: a deleted instrument or
preset drops the dangling assignment while keeping the NovaSynth notes.

## Content loading and memory

`content.ts` is a decoded-buffer LRU with a 128 MiB default budget. Instruments
are preloaded when assigned/restored and before every offline bounce. Playback
never silently substitutes a missing sample: a `content-not-loaded` error is
raised, and the bounce treats it as fatal. The UI shows decoded/needed counts.

## Live MIDI expression

`DawTransport.triggerLiveMidiNote()` returns a `LiveMidiNoteHandle` (`release`,
`setBendCents`, `setPressure`, `setTimbre`). The MIDI router calls it for the
selected synth/instrument track. MPE per-note bend and pressure, channel/poly
aftertouch and MPE slide (CC 74) all update the running voice.

## Verification

```bash
npm run typecheck
node scripts/test.mjs             # includes tests/instruments/mapping.test.ts
npm run test:instruments          # headless Firefox real Web Audio render
npm run build
npm run audit:licenses -- --strict
```

The browser harness renders every preset, checks sampled pitch/velocity/loops/
round-robin, wavetable morph/determinism, FM algorithms, granular grain counts,
macro/automation response, the arrangement bounce and the memory budget.
