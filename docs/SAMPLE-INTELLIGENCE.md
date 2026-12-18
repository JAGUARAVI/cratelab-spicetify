# Sample intelligence — analysis, tagging and collections

C6 adds a real analysis engine to CrateLab: arbitrary samples get a tempo and
beat grid, a key, monophonic notes (audio-to-MIDI), percussion transcription,
a groove/swing profile, loudness/spectral summaries, auto tags, similarity,
duplicate detection and automatic collections. Everything runs in the browser
(and in Node tests) with **no native backend, no WASM model downloads and no
third-party DSP dependency**.

- Source: `src/analysis/` (FFT, STFT, onsets, tempo, chroma/key, YIN pitch,
  drums, groove, features, collections, MIDI, orchestration).
- UI: **Analyze** tab (`src/ui/AnalysisPanel.tsx`) plus badges and smart
  collections in the Library (`src/library/SampleBrowser.tsx`).
- Persistence: IndexedDB `analysis` store keyed by asset id + content hash
  (`src/library/assetStore.ts`), hydrated by `libraryClient` on boot.
- Agent: `analyze_sample`, `get_sample_analysis`, `get_smart_collections`,
  `find_duplicate_samples`, `find_similar_samples`, `export_analysis_midi`.

---

## 1. Pipeline

`analyzeSample(audio, options)` (`src/analysis/analyze.ts`) runs:

1. **Mono preparation** — `prepareAnalysisSignal`, capped at 44.1 kHz with a
   windowed-sinc anti-alias filter (analysis at 44.1 kHz keeps hat/snare
   transients and makes results independent of the device sample rate).
2. **Loudness / spectrum** — peak, RMS, crest factor, 6-band spectral balance,
   spectral centroid and flatness.
3. **Onsets** — multi-band log-spectral flux (low/mid/high), centred mean
   removal, 3-tap smoothing, adaptive peak picking with parabolic sub-frame
   timing, and a measured start attack so a loop cut on beat 1 keeps its first
   onset.
4. **Tempo / beat grid** — autocorrelation + comb scoring, a dense tempo scan
   with phase-folded accent evidence, tatum constraints, half/double-time
   checks (accent balance, off-beat energy, IOI support), least-squares period
   refinement and downbeat/meter inference. A tempo supplied by library
   metadata locks the period and only fits the phase.
5. **Chroma / key** — peak-based log-frequency chroma (sub-bin peak
   interpolation, tuning estimate), Krumhansl–Kessler major/minor profiles with
   bass/root priors and a mode-ambiguity flag.
6. **Pitch / notes** — YIN with an FFT-accelerated difference function,
   hysteresis note segmentation, velocity from RMS, cents offset per note.
7. **Drums** — per-hit timbre features (attack-vs-pre-onset difference spectrum
   so a hat over a kick tail is judged on its own energy), lane classifier
   validated on the built-in kits, GM MIDI mapping.
8. **Groove** — per-subdivision micro-timing offsets, 8th-grid swing ratio and
   jitter; the on-beat slot is the reference so onset latency is not counted.
9. **Roles, tags, waveform peaks**, then `deriveTags` and the persisted record.

Analysis records are versioned (`version: 1`) and include a 64-bit FNV-1a
content hash. Re-importing identical audio reuses the stored record.

## 2. Accuracy (measured, reproducible in tests)

Fixtures are deterministic (seeded PRNG) in
`tests/fixtures/analysisSignals.ts`; the numbers below come from the committed
test suite and a 50-case sweep (`5 tempos × 10 seeds`).

| Property | Result |
|---|---|
| BPM on steady grooves (84–174 BPM, 8 bars, seeded) | **48/50 within 0.6 BPM (96%)**, tempo exactly recovered to ±0.1 BPM in the deterministic cases; the two misses are half-time readings at 174 BPM with low levels of the backbeat |
| Downbeat / bar 1 | correct (±60 ms) on all deterministic grooves; with metadata hints the grid locks exactly |
| Meter | 4/4 detected on 4/4 material (3/4 supported; defaults to 4/4 when ambiguous) |
| Swing ratio (straight, 10%, 20%, 30%) | **20/20 within 0.035**, max error 0.0023 |
| Key (static triads, 6 keys) | **6/6 exact** (C/A minor/F minor/D minor/Eb major/Bb minor), correlation ≥ 0.7 |
| Key (I–V–vi–IV progression) | C Major, confidence > 0.5 |
| Key (built-in loops, metadata BPM hint) | **6/8 exact** (Juno Cmaj7 → C Major, Rhodes Fm9 → F minor, Wurli Dm9 → D minor, A-minor melody, D-minor pad, C-minor vocal); the two root+fifth bass loops report the right root with the parallel major and `modeAmbiguous: true` (no third exists in the audio). Drum-only loops return `null` or a flag-set 808 key. |
| Tuning estimate (-25, 0, +18 cents) | within 4 cents |
| Pitch tracking (55–880 Hz sines) | within 0.5% (exactly recovered at 44.1 kHz) |
| Monophonic melody (8 notes, legato) | **8/8 correct pitches**, starts within 60 ms, velocity in range |
| Drum lane classification (36 built-in one-shots, 6 kits) | **≥ 92% exact** (measured 94–97%); kick/808 family 100%, snare 100%, closed/open hats 100% |
| Mixed-pattern transcription (16 hits over a kick/snare/hat pattern) | exact lane sequence with real library one-shots |
| Duplicate detection | exact hash + gain-scaled near duplicates grouped; kick vs snare not grouped |
| Analysis cost | 120 library assets (190 s of audio) in 16.2 s: mean 135 ms, p50 120 ms, p95 445 ms, max 513 ms (~11.7× realtime on a laptop CPU) |

Known limits (documented, not hidden):

- **One-bar loops with sparse transients** are genuinely ambiguous (a 4-onset
  bar can be heard at half or double time). Detection reports confidence and
  alternatives; library assets use their metadata BPM, which locks the grid.
- **Mode** is unverifiable when the audio has no third (root+fifth basslines):
  the record sets `modeAmbiguous` and lowers confidence rather than inventing a
  mode.
- **Polyphonic transcription** is not attempted: notes are monophonic by
  design (Melodyne-style polyphonic editing remains out of scope until the
  neural phase).
- Key detection on drum-only loops returns `null` by design (no pitched
  content), not a fabricated tonic.

## 3. UI

Open the **Analyze** tab:

- **Analyze sample** — analyses the loaded library asset (or the current
  sampler buffer). **Analyse library** walks every unanalysed asset with a
  progress readout and persists the results.
- **Waveform & beat grid** canvas draws peaks, beats (thin), bars (accent) and
  onset ticks; a second canvas shows the detected notes as a piano roll (or a
  drum-hit summary for percussive material).
- **Detection** card: BPM + confidence (low-confidence flag), key (+ mode
  ambiguity), swing, role/loop state, RMS/crest, brightness/centroid, root
  note, tempo alternatives.
- Actions: **Apply BPM**, **Apply key**, **Slice to grid** (chops the sample on
  the detected bar grid), **Export MIDI**, **Send melody to synth** (creates a
  synth track with the transcribed notes and velocities).
- **Tags**, **Similar samples**, **Collections** and **Duplicates**.

The Library tab gains analysis badges (BPM/key/role fall back to the analysis
when the manifest has no value) and a **Smart collections** sidebar.

## 4. Collections, similarity and duplicates

Collections are pure predicates over measured data (`src/analysis/collections.ts`):
Loops, One-shots, Kicks & 808s, Snares & Claps, Hats, Percussion, Bass, Keys &
Chords, Plucks & Mallets, Pads & Strings, Brass, Vocals, FX & Textures, five
tempo bands, minor/major keys, Bright, Dark, Swung, Mono, Wide, Loud/Compressed
and Dynamic. They are recomputed on demand, never stored as arbitrary
membership, so deleting/analysing a sample cannot leave a stale collection.

Similarity blends three unit-normalised blocks: harmony (12-bin chroma; skipped
for percussion, where it is meaningless), timbre (6 band energies) and shape
(duration, tempo, crest, onset rate, stereo width, brightness), with a duration
penalty. Duplicates use the exact content hash plus a ≥0.985 similarity *and*
close-duration near-duplicate rule.

## 5. Persistence

`libraryClient.analyzeAsset(id)` stores:

```
{ assetId, contentHash, analysis, savedAt, analysisVersion }
```

in the `analysis` object store (DB v2). Successful analysis notifies library
subscribers so the Library badges, smart collections and similarity views
refresh immediately. Storage failures are non-fatal (the in-memory record is
kept and a warning is logged).

## 6. MIDI export

`analysisToMidi` writes a format-1 SMF: a conductor track (tempo, meter) plus a
melody track (channel 1) and a drums track (channel 10, GM notes 35/36/38/39/42/46).
Notes are quantised to the grid (default 16ths) and carry velocities measured
from the audio. `slicesToMidi` exports one note per chop (C1 + slice index) on
the chop start times, matching the arrangement-export convention.

## 7. Tests

- `tests/unit/analysis-tempo.test.ts` — BPM/meter/downbeat/onset/groove.
- `tests/unit/analysis-key-pitch.test.ts` — chroma/key/tuning/pitch/melody.
- `tests/unit/analysis-drums-midi.test.ts` — lane accuracy, transcription,
  MIDI round-trip (parsed back with the SMF reader), real library loops.
- `tests/unit/analysis-features.test.ts` — feature schema, similarity,
  duplicates, tags and collections.
- `scripts/test-analysis-ui.mjs` — headless Firefox: load a library loop,
  analyse it, inspect BPM/key/tags/collections, export FLAC + WAV through the
  real render/encode path and apply the detected BPM.

Run: `npm run typecheck && npm test && npm run test:analysis-ui`.
