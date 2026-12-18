# DAWgify Core — loops & organic FX (real recordings)

Workstream output for `docs/SAMPLE-SOURCING-PLAN.md`. Every file here is built from
real recordings with licences that allow **commercial use and redistribution of the
raw audio**. Nothing is synthesised, and nothing was captured from Spotify or a demo.

* 17 deliverables (9 loops + 8 FX), 48 kHz / 24-bit WAV
* 10 sources, all CC0 1.0 or CC-BY 3.0/4.0 — see `licenses/SOURCES.md`
* per-file provenance, processing and SHA-256 in `manifest.json`

```
loops-fx/
  manifest.json        # one row per deliverable + source register
  audio/               # 17 WAV delivery files
  licenses/            # CC0 / CC-BY texts + evidence snapshots + SOURCES.md
  README.md
```

---

## 1. Deliverables

| File | Asset id | Type | Tempo / bars / key | Dur (s) | Ch | Peak dBFS | RMS dBFS | SHA-256 (head) |
|---|---|---|---|---|---|---|---|---|
| `drum-loop-boombap-90.wav` | `core.loops.drum-loop-boombap-90` | loop | 90 BPM / 2 bars / — | 5.333 | 2 | -3.35 | -18.83 | `d136f9f94fa35c56…` |
| `drum-loop-trap-140.wav` | `core.loops.drum-loop-trap-140` | loop | 140 BPM / 2 bars / — | 3.429 | 2 | -3.68 | -19.03 | `f7768cb3a9c3a8ff…` |
| `drum-loop-house-124.wav` | `core.loops.drum-loop-house-124` | loop | 124 BPM / 2 bars / — | 3.871 | 2 | -3.35 | -18.90 | `02035a602a54050c…` |
| `drum-loop-lofi-84.wav` | `core.loops.drum-loop-lofi-84` | loop | 84 BPM / 2 bars / — | 5.714 | 2 | -3.35 | -19.30 | `9cc5f20e872a6987…` |
| `chord-loop-rhodes-fmin-90.wav` | `core.loops.chord-loop-rhodes-fmin-90` | loop | 90 BPM / 2 bars / F minor | 5.333 | 2 | -5.23 | -20.02 | `231cbec30ed38fee…` |
| `chord-loop-wurli-dmin-84.wav` | `core.loops.chord-loop-wurli-dmin-84` | loop | 84 BPM / 2 bars / D minor | 5.714 | 2 | -4.11 | -20.02 | `4220a0f9bb58dd21…` |
| `melody-loop-pluck-amin-92.wav` | `core.loops.melody-loop-pluck-amin-92` | loop | 92 BPM / 2 bars / A minor | 5.217 | 2 | -5.43 | -22.57 | `49ebf6a02658acc3…` |
| `vocal-chop-loop-95.wav` | `core.loops.vocal-chop-loop-95` | loop | 95 BPM / 2 bars / C minor | 5.053 | 2 | -1.17 | -22.84 | `a667505ab76d1647…` |
| `pad-loop-dusk-80.wav` | `core.loops.pad-loop-dusk-80` | loop | 80 BPM / 2 bars / A minor | 6.000 | 2 | -8.71 | -23.43 | `acee6bc4d954fbd1…` |
| `vinyl-crackle.wav` | `core.fx.vinyl-crackle` | fx | texture loop, 4 s | 4.000 | 1 | -1.00 | -31.73 | `7ad3402c972ac1c2…` |
| `vinyl-pop.wav` | `core.fx.vinyl-pop` | fx | one-shot | 0.500 | 1 | -1.00 | -34.29 | `b7ffc7c375b7c5c9…` |
| `reverse-cymbal.wav` | `core.fx.reverse-cymbal` | fx | one-shot | 1.500 | 2 | -5.22 | -22.00 | `9990fa7bb4d8ecd3…` |
| `impact-boom.wav` | `core.fx.impact-boom` | fx | one-shot | 1.800 | 2 | -1.00 | -21.74 | `12df411a117f7002…` |
| `whoosh.wav` | `core.fx.whoosh` | fx | one-shot | 1.200 | 2 | -3.11 | -22.00 | `cea5171c9f21717e…` |
| `air-sweep.wav` | `core.fx.air-sweep` | fx | one-shot | 1.600 | 2 | -9.96 | -24.00 | `80cf0540502bfb7b…` |
| `room-texture-drone.wav` | `core.fx.dark-drone` | fx | texture loop, 2.8 s | 2.800 | 2 | -13.69 | -24.00 | `d5e069cecae99a4c…` |
| `metal-hit.wav` | `core.fx.metal-hit` | fx | one-shot | 1.300 | 2 | -1.00 | -22.78 | `edf25bd1b7161f5c…` |

Loop points are `[0, endSample]` at 48 kHz — sample-exact and reported per file in
`manifest.json` (`loopPoints.startSample` / `endSample` / `startSec` / `endSec`):

| Loop | Samples | Seconds |
|---|---|---|
| boombap 90 | 0 → 256000 | 0 → 5.333333 |
| trap 140 | 0 → 164571 | 0 → 3.428563 |
| house 124 | 0 → 185806 | 0 → 3.870958 |
| lofi 84 | 0 → 274286 | 0 → 5.714292 |
| rhodes Fm9 90 | 0 → 256000 | 0 → 5.333333 |
| wurli Dm9 84 | 0 → 274286 | 0 → 5.714292 |
| pluck Am 92 | 0 → 250435 | 0 → 5.217396 |
| vocal chop Cm 95 | 0 → 242526 | 0 → 5.052625 |
| pad Am 80 | 0 → 288000 | 0 → 6.000000 |
| vinyl crackle | 0 → 192000 | 0 → 4.000000 |
| room drone | 0 → 134400 | 0 → 2.800000 |

Whole-bar lengths (e.g. 2 bars at 140 BPM = 164571.4 samples) are rounded to the
nearest sample; the resulting tempo error is < 0.001 %.

---

## 2. Licences

| Source | Licence | Commercial | Raw-file redistribution | Attribution |
|---|---|---|---|---|
| Virtuosity Drums (Versilian Studios / Karoryfer) | CC0 1.0 | ✔ | ✔ | not required (credited anyway) |
| VSCO 2 Community Edition | CC0 1.0 | ✔ | ✔ | not required (credited anyway) |
| Producer Space — Soulful House Vocals | CC0 1.0 | ✔ | ✔ | not required (credited anyway) |
| qubodup — bamboo swishes | CC0 1.0 | ✔ | ✔ | not required |
| qubodup — dry-leaf rustles | CC0 1.0 | ✔ | ✔ | not required |
| Thimras — park ambiences | CC0 1.0 | ✔ | ✔ | not required |
| TheSurfboardingGiraffe — vinyl noise (Freesound 719879) | CC0 1.0 | ✔ | ✔ | not required |
| jRhodes3c (Jeffrey Learman) | CC BY 4.0 | ✔ | ✔ (explicit) | **required** |
| Greg Sullivan Wurlitzer EP200 | CC BY 3.0 | ✔ | ✔ | **required** |
| el_mar — TU Delft room | CC BY 3.0 | ✔ | ✔ | **required** |

Attribution strings are stored per asset in `manifest.json` (`attribution`) and
consolidated in §6 below. Evidence snapshots and licence texts: `licenses/`.

---

## 3. How the loops were made

**Drum loops** — assembled (programmed) from single hits of a real, six-mic jazz
kit, then given a light tanh soft-clip so all four land at −17 LUFS. Close mic + overhead + room are summed per hit; each hit is trimmed to its
onset and attack-normalised so kick/snare/hats sit at a conventional balance. The
groove (which hit, when, velocity) is original programming; every sound is a real
recording.

**Chord loops** — real sampled electric pianos: 1977 Rhodes Mk I (`jRhodes3c`) for
Fm9 → Dbmaj9, Wurlitzer EP200 for Dm9 → Gm9. Both source libraries have a sparse
note map, so notes are taken from the nearest sampled key and transposed. Maximum
transposition: +3 semitones (Rhodes), one octave + 2 semitones (Wurlitzer, for the
root note that only exists one octave lower). Chords are spread 8–12 ms with
velocity differences between chord layers and a soft mid-bar re-attack.

**Pluck melody** — written A-minor figure played on VSCO 2's concert harp, no pitch
shifting, natural decays, ±15 % pan per note.

**Vocal chop** — real female vocal slices from Producer Space's CC0 pack. Each slice's
f0 is measured, then the slice is resampled to C4/Eb4/G4/Bb4/C5 and cut to ~260 ms.
The 2-bar pattern also doubles a few stabs an octave down.

**String pad** — VSCO 2 violin, viola and cello *section* sustains (two takes per note,
panned wide) forming an Am9 voicing. This replaces the synthetic "Dusk Pad".

Seamless looping: drum/kick tails are wrapped at the seam (max 180 ms), sustained
material is tail-crossfaded into the head (250 ms – 1.2 s), and every filter chain
is run on a 3× tiled copy with the middle repeat kept, so IIR filters are at steady
state across the loop point (no start-up transient). Drum loops also carry a 5 ms
lead-in so the loop never starts mid-transient.

## 4. How the FX were made

| File | Construction |
|---|---|
| `vinyl-crackle` | 4 s of a real vinyl surface-noise recording (densest, most even section), 100 ms seam crossfade |
| `vinyl-pop` | a single real click from the same recording, with natural lead-in and decay |
| `reverse-cymbal` | real crash (OH + room mics), 1.5 s, played backwards |
| `impact-boom` | real bass drum ×2 (12 ms apart) + real anvil pitched −2 st and low-passed, soft-saturated |
| `whoosh` | real dry-leaf rustle sped 1.55×, arched with a 0.9→12.9 kHz opening sweep, plus a real bamboo-stick air stroke on the attack |
| `air-sweep` | real park wind gust with a time-varying low-pass opening 250 Hz → 9 kHz |
| `room-texture-drone` | real quiet-library room tone (ventilation), low-passed, soft-limited, slow swell |
| `metal-hit` | real anvil strike, trimmed |

## 5. Validation

Every file was checked programmatically (`ffprobe` + sample-level analysis):

* 48 000 Hz, 24-bit PCM, correct channel count (mono only where the source is mono:
  vinyl crackle/pop); **no file exceeds −1.00 dBFS peak** (drum loops peak at ≈ −3.4 dBFS
  because the true-peak ceiling, not the sample peak, sets their loudness);
* no DC offset (|DC| < 0.0001);
* loop seam: `|x[0] − x[−1]|` compared with the 99.9th percentile of sample-to-sample
  deltas — all looping files are within the normal signal slope (no clicks);
* trim sanity: every file non-silent, no truncated tails (fade-outs on one-shots);
* loudness: all four drum loops −17 LUFS (±0.3) via a soft-clip limiter; keys −18,
  melody −20, vocal −18, pad −20,
  FX set by RMS so they layer predictably.

The master gain is static (no compression pumping), with the peak ceiling applied
as the limiting factor, so dynamics are preserved.

## 6. Attribution block (copy into `NOTICE.md` when integrated)

```
Loops & organic FX include recordings from:
- Virtuosity Drums by Versilian Studios & Karoryfer Samples — CC0 1.0
  https://github.com/sfzinstruments/virtuosity_drums
- VSCO 2 Community Edition by Versilian Studios (Sam Gossner, Simon Dalzell) — CC0 1.0
  https://github.com/sgossner/VSCO-2-CE
- Producer Space — Soulful House Vocals — CC0 1.0
  https://archive.org/details/producer-space-cc0-sample-library
- qubodup (Iwan Gabovitch) — bamboo swishes, dry-leaf rustles — CC0 1.0
  https://opengameart.org/content/swish-bamboo-stick-weapon-swhoshes
  https://opengameart.org/content/20-rustles-dry-leaves
- Thimras — park ambiences — CC0 1.0
  https://opengameart.org/content/park-ambiences
- TheSurfboardingGiraffe — vinyl record noise — CC0 1.0
  https://freesound.org/s/719879/
- Rhodes samples from jRhodes3c by Jeffrey Learman — CC BY 4.0
  https://github.com/sfzinstruments/jlearman.jRhodes3d
- Wurlitzer EP200 samples by Greg Sullivan (SFZ mapping by kinwie) — CC BY 3.0
  http://www.sullivang.net/
- Room ambience recorded by el_mar — CC BY 3.0, via Wikimedia Commons
  https://commons.wikimedia.org/wiki/File:20121112_TU_Delft_Library,_quiet_study_room_-_general_ambience_-_SoundCloud_-_el_mar.ogg
```

## 7. Kept synthetic (intentional)

| Asset | Why |
|---|---|
| `core.loops.chord-loop-juno-cmaj-100` | Juno polysynth pad — inherently synthetic |
| `core.loops.bass-loop-sub-fmin-90` | sub/sine bass — inherently synthetic |
| `core.loops.bass-loop-acid-gmin-124` | 303-style acid — inherently electronic |
| `core.fx.riser-noise`, `riser-tonal`, `downlifter`, `sub-drop` | synthetic transition effects |
| `core.fx.tape-stop` | synthetic pitch/level effect |
| `core.fx.glitch-stutter`, `laser-zap`, `sparkle` | synthetic digital effects |
| `core.fx.heartbeat` | intended synthetic effect; no cleared body-sound recording sourced |

## 8. Blocked

| Asset | Why |
|---|---|
| `core.fx.shutter-click` | No lossless, verifiable CC0/PD shutter recording found. The only candidate (OpenGameArt “camera” by themightyglider, CC0) is an OGG re-arrangement whose stated original (`archive.org/details/CameraShutter`) is gone, so provenance and quality are insufficient. Needs a direct field recording with an explicit CC0/CC-BY grant. |

## 9. Integration notes

* Asset ids in `manifest.json` match the current `CORE_ASSET_DEFS` ids, so saved
  sessions keep resolving the same slots. `room-texture-drone.wav` is mapped to
  `core.fx.dark-drone`; rename the display name to “Dark Drone (Room Texture)” when
  regenerating the pack.
* Durations differ from the synthetic originals (drum loops are now 2 bars; textures
  are 4 s / 2.8 s) — regenerate `durationSec`, `waveformPeaks`, `sizeBytes`,
  `sampleRate` (48 000) and `channels` from these files.
* Only `src/library/packs/core/generated.ts` + `manifest.ts` + `LICENSES.md` /
  `NOTICE.md` need to change; no runtime code was touched by this workstream.
* Raw WAVs are loudness-matched per category, not peak-normalised to 0 dBFS, so
  layering balances hold out of the box.

## 10. Reproducing

The build lives outside the repo in the working scratch directory and consists of
small Python scripts (`lib.py`, `build_drums.py`, `build_instruments.py`,
`build_vocal.py`, `build_fx.py`, `components.py`, `master.py`, `validate.py`,
`generate_manifest.py`) driving ffmpeg/sox + numpy. Each output row in
`manifest.json` names its exact components (with SHA-256 and format), its processing
chain, and its final gain, so any file can be re-derived or audited independently.

## 11. Caveats

* These files were validated numerically (format, levels, seams, spectra, pitch) and
  by inspection of waveforms/spectrograms; they were not auditioned by a human before
  hand-off. Please A/B the four drum loops and the whoosh in the app before shipping.
* Transposition is within normal sampler practice (≤ 3 st for the Rhodes); the
  Wurlitzer root notes use one octave transposition where the source library has no
  sample in that octave.
* The vinyl crackle/pop are mono because the source recording is mono.
* The room drone is a *room tone* (ventilation) rather than a musical drone — it is
  the “room texture/drone” replacement for the old synthetic dark drone.
