# Arrangement, MIDI & Automation

This document is the reference for MIDI import/export, piano-roll editing,
drawn automation, arrangement structure, clip fades and the related MCP tools.

The implementation lives in `src/midi/`, `src/automation/`,
`src/arrangement/`, `src/ui/PianoRoll.tsx`, `src/ui/AutomationLanes.tsx` and
`src/ui/ArrangementExtras.tsx`, integrated through the app shell, sequencer,
synth studio, transport, engine, types, persistence, styles and the MCP server.

---

## 1. Standard MIDI File I/O (`src/midi/smf.ts`)

Zero-dependency parser/writer, no DOM/Node APIs.

### Parser

- `parseSmf(data: ArrayBuffer | Uint8Array): SmfFile`
- Reads `MThd` + `MTrk` chunks, format 0/1/2, PPQ time division.
- Handles running status, note-on/note-off (note-on velocity 0 = note-off),
  overlapping notes of the same pitch (FIFO pairing), program changes, and all
  system-common/SysEx payloads (skipped safely).
- Meta events: track name, instrument name, tempo (all of them), time signature,
  marker/cue, end-of-track.
- Unknown chunks are skipped; malformed/truncated data throws a descriptive
  `Error`; non-fatal oddities are collected in `warnings`.
- SMPTE division is detected (`smpte`, `smpteFps`, `ticksPerFrame`) and converted
  to musical time (seconds → beats at the file tempo) on import.

### Writer

- `writeSmf(file: SmfFile): Uint8Array` — deterministic format 0 (single track)
  or format 1 (conductor + tracks), VLQ delta encoding, clamped values.
- `summarizeSmf(file)` returns an agent-friendly summary.

---

## 2. Arrangement mapping (`src/midi/arrangementMidi.ts`)

### Export

`buildArrangementSmf(state)` renders the whole arrangement:

- Track 0 "CrateLab Conductor": tempo (or a `tempoMap`), time signature,
  markers/sections (`[Section Name]`).
- Sampler tracks: one note per clip at `C1 (36) + sliceIndex + chromaticOffset`,
  duration = clip length, velocity = clip velocity × clip gain. Audio is not
  embedded in MIDI.
- Drum tracks: General MIDI percussion on channel 10:
  kick 36, 808/sub 35, snare 38, closed hat 42, open hat 46, perc 39.
- NovaSynth tracks: real note numbers, 16th-note tick positions and
  `lengthSteps` durations, one MIDI channel each (never channel 10).
- Honors mute/solo and per-bar `mutedBars`; clips outside the arrangement are
  skipped.

### Import

`planMidiImport(file, options)` is pure and returns a plan; `AppShell` applies it.

- Tempo = first tempo event; all tempo changes are returned in `tempoMap` and a
  warning explains that playback is single-tempo (note positions are beat-based
  and unaffected).
- Time signature = first meta event, else the project meter (`fallbackTimeSignature`).
- Markers map to CrateLab markers; names matching intro/verse/chorus/drop/… or
  `[bracketed]` become sections.
- Channel 10 / GM percussion is split from melodic channels even inside a merged
  format-0 track, then mapped onto the 6 drum lanes.
- Each melodic channel becomes one NovaSynth track named after the MIDI track;
  register chooses the suggested voice (bass / keys / pad / bell).
- Notes are quantized to 16ths (off-grid notes counted in warnings), deduped per
  step+pitch (highest velocity wins), outside MIDI 12–108 or beyond 128 bars
  dropped and counted.

---

## 3. Piano roll (`src/ui/PianoRoll.tsx`)

- Draw / erase / select tools, note length, snap grid (1/16 … bar).
- Drag-move selections (shift-click, marquee, Ctrl+A), right-edge resize,
  arrow-key nudge, collision-safe moves (moved notes win).
- Velocity lane: drag paint per step, multi-select velocity slider.
- Scale root + 11 scales, scale highlighting, optional draw lock, "Fit" snap.
- Ghost notes from other synth tracks.
- Quantize, musical humanize (timing + velocity), legato, duplicate-to-next-bar,
  copy/paste/duplicate/delete, clear visible bars, ±12 semitone transpose.
- All edits flow through `onUpdateTrack({ synthSteps })` so undo, autosave and
  MIDI export see the same data.
- Compose bar and chord track integration: arp, strum, note repeat, probability,
  ratchet/flam, per-note swing, strength quantize, seeded humanize, groove
  apply/extract, scale fit, chord ruler strip, chord-tone row highlight and
  chord stamping. See `docs/COMPOSITION-AUTOMATION.md`.

## 4. Automation (`src/automation/automation.ts`)

- `AutomationLane { trackId, param, enabled, points[] }` stored per project.
- Params: `volume` (0–1.4), `pan` (−1..1), `filterCutoff` (Hz, synth only),
  `send` (0–1 dry/wet to the track's FX bus).
- Point curves: `linear`, `ease` (smoothstep), `hold` (step). End values hold.
- `resolveTrackParams` is the single resolver used by live playback *and*
  offline bounce: drawn automation overrides the static value for its parameter,
  LFO/pump controllers continue to modulate parameters without an envelope.
- Live: automated volume/pan/send are applied continuously (20 ms transport tick)
  to the persistent per-track bus; filter cutoff is sampled at note-on.
- Offline: the bounce schedules volume/pan/dry/wet ramps at 32 samples per beat
  using the same resolver, so a drawn fade sounds identical in both paths.
- Send automation uses a true dry/wet split (dry → master, wet → FX bus). The
  static `DawTrack.fxSendLevel` (default 1) is the base value.
- Recording modes (`read`, `write`, `latch`, `touch`, `trim`), repeating
  automation clips, macro knobs, one-way parameter links and the LFO/macro
  modulation matrix extend the same resolver. They are documented in
  `docs/COMPOSITION-AUTOMATION.md`.

## 5. Structure, meter, count-in, clip fades, templates

- `meter.ts`: 4/4, 3/4, 5/4, 6/8, 7/8, 12/8,… bar length and 16th grid are
  derived from the meter. `barIndexAtBeat`, `stepInBar`, `patternStepFor` keep
  drum/synth patterns bar-aligned.
- Markers/sections (`Marker`): draggable markers, colored section bands with
  drag-move and right-edge resize, inline rename, delete chips, add at playhead.
- Count-in: 0/1/2 bars; clicks on the meter's beat unit with accented downbeats.
- Per-clip `gain`, `fadeInBeats`, `fadeOutBeats` on `SequencerEvent`, applied in
  live playback and the offline bounce, inspector in the chop timeline.
- Templates (`src/arrangement/templates.ts`): boom-bap 90, trap 140, lo-fi 82,
  3/4 waltz, empty 8-bar; each ships tracks, tempo, swing, meter and sections.

## 6. Persistence & undo

- `FullDawSession` schema 4 adds `automation`, `markers`, `timeSignature`,
  `countInBars`, plus the additive composition/automation fields (`chordTrack`,
  `grooveTemplates`, `automationMode`, `automationClips`, `macros`, `modRoutes`,
  `parameterLinks`); older sessions load with defaults.
- Autosave, JSON project export/import, undo/redo snapshots and `get_studio_state`
  all include the new fields.
- Continuous gestures are coalesced for undo (one snapshot at gesture start plus
  a throttled auto snapshot), avoiding stack floods during drags.

## 7. MCP tools

| Tool | Purpose |
|---|---|
| `import_midi` | Import a local `.mid` (`filePath`) or base64; maps drums/synths, tempo, meter, markers |
| `export_midi` | Format-1 export; browser download, Hub save, `outputPath`, base64 |
| `set_automation` | Create/replace/clear a drawn envelope |
| `set_automation_mode` | Select read/write/latch/touch/trim recording |
| `set_automation_clip` | Create/replace/clear a repeating automation clip |
| `create_macro` / `set_macro` / `remove_macro` | Macro knobs and parameter targets |
| `set_mod_route` / `remove_mod_route` | LFO/macro modulation-matrix routes |
| `link_parameter` / `remove_parameter_link` | One-way parameter links |
| `get_chord_track` / `set_chord_track` | Read/edit chord track and chord events |
| `generate_chords` / `detect_chords` / `save_chord_set` | Generate, detect and save progressions |
| `arpeggiate`, `strum_notes`, `note_repeat`, `quantize_notes`, `humanize_notes`, `set_note_expression`, `fit_notes_to_scale` | Deterministic note transforms |
| `list_grooves`, `extract_groove`, `apply_groove`, `set_drum_dynamics` | Groove templates and drum step dynamics |
| `add_marker` | Add a marker or section |
| `remove_marker` | Remove by id/name/beat |
| `set_time_signature` | Change project meter |
| `set_count_in` | Count-in bars |
| `set_clip_fades` | Clip gain and fade in/out |
| `get_tempo_map` | Read map points, range, fixed/variable state, duration and BPM at the playhead |
| `set_tempo_map` | Replace the global tempo map (step/ramp points) or reset to fixed tempo |
| `apply_template` | Load a starter arrangement |

`set_arrangement` clip events also accept `gain`, `fadeInBeats`, `fadeOutBeats`.

---

## 8. Known limits

- Variable tempo is supported. MIDI tempo events import as **step** points
  (MIDI tempo events are instantaneous jumps) and export either as exact step
  points or as sampled intermediate events for a `linear` ramp. Notes always
  keep their beat positions. See `docs/TEMPO-MAP.md`.
- Audio clips are **not auto-warped** by a tempo map in this phase; beat-based
  events (sampler chops, drums, synth notes, metronome, swing) follow it.
- Filter-cutoff automation is sampled at note-on (live and bounce identically);
  it does not sweep a sustained note continuously.
- Sampler audio does not travel in MIDI; chops export symbolically as notes.
- `filterCutoff` automation is only offered for synth tracks; other tracks expose
  volume, pan and send.
- Automation recording covers live fader/pan/send and synth filter-cutoff moves;
  arbitrary node parameters are not recordable yet.
- MIDI export does not represent fractional note probability (zero skips the
  note; ratchet/flam/offsets and drum velocity/offsets are written).

## 9. Tests

`npm test` bundles every `src/**/*.test.ts(x)` with esbuild and runs it under
Node's test runner. Coverage includes SMF parse/write (running status, overlapping
notes, truncation, SMPTE, clamping), MIDI import planning and round-trips, meter
math, automation envelopes/resolution, session persistence (including legacy
sessions) and server-rendered smoke tests for the new UI.
