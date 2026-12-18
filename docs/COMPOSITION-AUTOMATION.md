# Composition tools and automation recording

Status: **implemented** (Spotify-native Web Audio only, no native backend).
This workstream ports and completes the preserved `feature/production-composition`
and `feature/production-tempo-automation` work onto the current tempo-map
architecture without replacing the variable-BPM tempo map.

## 1. Composition core (`src/composition/`)

| Module | What it owns |
|---|---|
| `rng.ts` | FNV-1a hashing + deterministic mulberry32 PRNG (no `Math.random`). |
| `theory.ts` | Chord intervals/qualities, symbols, inversion voicing, symbol parser, chord detection, diatonic harmony. |
| `chords.ts` | Progression presets, voice-led generation, chord→piano-roll steps, detection from notes, chord sets, pad perform, sanitizer. |
| `transform.ts` | Arpeggiator, strum, note repeat, scale fitting, velocity bulk edit. |
| `groove.ts` | Built-in MPC/triplet/boom-bap/trap grooves, groove extraction/application (synth + drums), strength quantize with swing, seeded humanize, per-note swing, probability/ratchet/flam setters, persistence sanitizers. |
| `performance.ts` | Shared deterministic note/drum expansion used by live transport, offline bounce, stem renders and MIDI export. |

### Chord track

- `ChordTrackState` persists key, scale, chord events, reusable `ChordSet`s,
  active set and pad mode (`degrees` / `set`).
- The Chord Track panel in the Sequencer shows the real project chord events on
  the beat timeline, progression preset + bars/chord + rhythm + octave controls,
  Generate/Detect/Save Set/Clear and a playable Pad Perform grid (Scale degrees
  or saved chord set). Pads audition through the selected synth voice; the
  optional "Write at playhead" checkbox stamps the chord notes into the synth.
- The piano roll draws a chord ruler strip, highlights chord tones in the row
  background and exposes a chord selector + Stamp button at the playhead.
- Generated progressions are deterministic; `voiceLead` picks the inversion
  closest to the previous voicing.

### Note transforms and grooves

- Piano roll **Compose** bar: arpeggiator (up/down/up-down/down-up/as-played/
  random with rate, octaves and gate), strum (spread/order/velocity spread),
  note repeat, probability, ratchet, flam, per-note swing, strength quantize
  with swing, seeded humanize, groove apply/extract and scale fit.
- Every operation is pure and writes normal `SynthStep`s through the piano
  roll's `commit`, so plain undo/redo, autosave, project JSON and MIDI export
  see them exactly like hand edits.
- Groove templates hold per-16th timing/velocity cells with circular averaging
  on extraction. Built-in presets plus user-extracted templates persist in the
  project (`grooveTemplates`).
- `SynthStep` gained `probability`, `ratchet`, `flam` and `offsetSteps`, all
  sanitized on load and validated by `validate_project`.

### Drum step dynamics

- `DawTrack.drumDynamics` stores per-lane velocity/probability/offset arrays.
- The drum sequencer adds a **Step Dynamics** drag-paint lane (lane selector,
  Velocity / Probability / Micro-timing field) plus Apply Groove / Extract
  controls.
- `drumHitAt()` resolves the hit deterministically per absolute song step;
  live transport, offline bounces, stems and MIDI export all call it.

### Tempo-map integration

- All composition data is beat/16th-based. The transport converts note gates
  and micro-timing offsets into local seconds through
  `scheduleSecondsBetween` on the current tempo map, so swing, groove offsets,
  flam/ratchet hits and note lengths follow step and ramp tempo changes.
- Live and offline paths use identical conversions (`DawTransport`,
  `MixerEngine`). A tempo edit changes *when* composed notes land without
  altering stored beats.

## 2. Automation recording and modulation

### Recording (`src/automation/recording.ts`)

- `AutomationMode = read | write | latch | touch | trim`.
- The pure `AutomationRecorder` receives transport beat + control value:
  - **read**: strict no-op;
  - **write**: replaces points from the first touch onward (anchors pre-touch
    value so earlier curve is preserved);
  - **latch**: keeps writing the last value until the pass stops (transport
    clock tick);
  - **touch**: writes while the control is held and bridges back to the
    pre-existing curve at release;
  - **trim**: shifts the existing lane by a normalized offset (`lane.trim`)
    without deleting points.
- AppShell starts a pass on play in a write mode (one undo snapshot), records
  live mixer fader/pan/send moves and synth filter-cutoff edits, coalesces
  touch release after 220 ms and commits on pause/stop.
- `AutomationModulationPanel` selects the mode and edits clips, macros, links
  and matrix routes. A clip can be created at the playhead or captured from the
  selected track's drawn lane, and its local points (beat/value/curve) are
  editable inline.

### Resolution (`src/automation/automation.ts`)

- `resolveTrackParams` remains the single source of truth for live and offline.
  Resolution order per parameter: automation clip → drawn lane (+ trim) →
  macro target → static base; ModControllers then apply when no drawn lane/clip
  is active; parameter links apply in normalized space (one level deep, no
  cycles); modulation-matrix routes apply last (add/multiply/replace).
- `AutomationModulationPanel` and the resolver share `paramSpec.ts`.
- Live transport keeps updating automated/modulated tracks continuously; the
  offline bounce samples the same resolver densely (modulation active) or at
  exact breakpoints (pure linear lanes, preserving the fast path).
- Render-cache fingerprints include clips, macros, routes and links; track
  freeze fingerprints include the ones that affect that track.

## 3. Persistence, undo and MCP

- `FullDawSession` / project JSON add `chordTrack`, `grooveTemplates`,
  `automationMode`, `automationClips`, `macros`, `modRoutes`, `parameterLinks`.
  Legacy sessions omit them and load unchanged.
- `sanitizeLoadedArrangement` drops references to deleted tracks, clamps points
  and lengths, validates groove cells, sorts/dedupes chord events and clamps
  chord track content to the song length.
- Undo/redo snapshots include every new field; pointer-painted drum dynamics use
  coalesced undo.
- MCP tools:
  - automation: `set_automation_mode`, `set_automation_clip`, `create_macro`,
    `set_macro`, `remove_macro`, `set_mod_route`, `remove_mod_route`,
    `link_parameter`, `remove_parameter_link`; `get_automation` returns all
    automation state; `validate_project` checks references/ranges.
  - composition: `get_chord_track`, `set_chord_track`, `generate_chords`,
    `detect_chords`, `save_chord_set`, `arpeggiate`, `strum_notes`,
    `note_repeat`, `quantize_notes`, `humanize_notes`, `set_note_expression`,
    `fit_notes_to_scale`, `extract_groove`, `apply_groove`, `list_grooves`,
    `set_drum_dynamics`.
- `get_capabilities` advertises chord track/generation/detection, groove
  templates, note transforms, drum dynamics, automation recording, clips,
  macro controls and the modulation matrix.

## 4. Tests

- `src/composition/composition.test.ts` — theory, generation/detection, pads,
  groove round-trips, transforms, deterministic expansion.
- `src/composition/integration.test.ts` — sanitizers, tempo-map offset/gate
  conversion, ratchet MIDI export, fingerprint sensitivity.
- `src/automation/recording.test.ts` — write/latch/touch/trim/read, clips,
  macros, links, matrix.
- `src/store/persistence.test.ts` — session mirror carries all new fields.
- `tests/render-harness.ts` — deterministic composition bounce, micro-timing and
  drum velocity in rendered audio, automation clip/macro level changes.
- `scripts/test-features-ui.mjs` — real headless Firefox: chord generate,
  pad perform, undo/redo, automation mode selector, macro and clip creation.
- `tests/integration/mcp-parity.test.mjs` — tool catalog/handler parity,
  argument validation and forwarding.

## 5. Known limitations

- MIDI export writes ratchet/flam/offset timing and drum velocity/offsets, but
  probability is a per-song-step playback decision; zero-probability notes are
  omitted and fractional probability is not represented in SMF.
- Groove templates are 16th-grid tables (up to 64 cells); they do not stretch
  odd meters beyond the bar-aligned pattern mapping.
- Automation recording currently records live fader/pan/send and synth filter
  cutoff moves. Arbitrary plugin-node parameters are not recordable yet.
