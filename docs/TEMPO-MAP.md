# Variable BPM / tempo map

Status: implementation plan, Spotify-native Web Audio only. No custom backend, no
app reload during development.

## How modern DAWs do it

- **Ableton Live**: tempo is a normal automatable control on the Main track. An
  automation envelope in Arrangement View holds breakpoints; a slope is a ramp,
  two points close together are a jump. Tempo range min/max scales the lane.
  Warped audio follows tempo; unwarped audio does not.
- **FL Studio**: a Tempo automation clip controls the single project tempo.
  Points can be Hold (instant switch) or a curve (ramp with tension). Audio
  clips need Realtime > Stretch to follow the changing tempo.
- **Logic Pro**: dedicated Tempo track with tempo points and curves; Tempo
  Operations can create curves, scale, stretch, thin, randomize and round tempo
  changes. Audio can follow via Flex/Smart Tempo.
- **Cubase**: dedicated Tempo track with tempo events whose curve type is Jump
  or Ramp. The track can be disabled to use one fixed tempo. Tempo recording is
  possible while the transport runs.
- **Studio One / Reaper / Pro Tools**: equivalent tempo maps with point/ramp
  events; MIDI follows the map, audio follows only if in a tempo-following mode.

Common model:

1. A tempo map is a list of points on the musical beat timeline.
2. Each point has a BPM and a curve type for the segment entering it
   (step/jump vs ramp/linear/curved).
3. MIDI/beat-based events stay on beats; the map converts beats ↔ seconds.
4. Audio clips only follow if they are in a time-stretch/tempo-follow mode.
5. A fixed-tempo project is just a one-point tempo map.

## CrateLab implementation

- `src/arrangement/tempoMap.ts` (already added): typed points, normalization,
  tempo-at-beat, analytic beat↔seconds conversion, cumulative segments,
  seconds-per-beat, duration and fingerprint.
- `TempoPoint = { beat, bpm, curve: "linear" | "step" }`.
  - `linear` = BPM ramps between the previous point and this point.
  - `step` = BPM holds until this point, then jumps.
  - One point at beat 0 means constant tempo.
- The existing project BPM remains the fallback/base tempo. An empty map is
  constant BPM.
- Song events remain beat-based. Audio is scheduled at the map-derived seconds.
  Audio clips are not automatically time-stretched; this first implementation
  changes musical timing for sampler/synth/drum events and scheduling. A future
  clip warp mode can make audio content follow tempo.

### Engine integration

- `ArrangementState` gets `tempoMap?: TempoMap`.
- Live `DawTransport`: convert beat↔context time via the tempo map for:
  - playhead updates, seeking, loop bounds, count-in,
  - cached performance segments,
  - frozen-track scheduling,
  - sampler clips/events, synth/drum steps,
  - metronome clicks and swing offsets,
  - note gate/fade durations (use local seconds between beat positions).
- `renderArrangementAudio` / `MixerEngine`: use the same map for offline event
  scheduling, total duration, tails, metronome and master bounce range.
- Render-cache fingerprints include the tempo-map signature; quality/chunk
  changes still invalidate conservatively.
- MIDI export: emit tempo events at map points; export note timing in beats.
- MIDI import: optionally import tempo events into a tempo map; otherwise keep
  project tempo and document.
- Persistence: add `tempoMap` to `FullDawSession`, project JSON, autosave
  mirror, session normalization/migration, undo/redo snapshots.
- MCP: `get_tempo_map` / `set_tempo_map` (or equivalent) and project summary.

### UI

- A collapsible **Tempo** section in the Sequencer, above/below Sections.
- One horizontal BPM lane over the same beat timeline:
  - click to add a point,
  - drag vertically to change BPM,
  - drag horizontally to move it (snapped to beat/bar),
  - right-click / button to delete,
  - curve toggle per point (Ramp/Step),
  - numeric BPM input for the selected point,
  - min/max display range and a "Fixed tempo" reset.
- Ruler/transport show current BPM while playing.
- Tempo lane should not be confused with track parameter automation; it is a
  global tempo track, matching Logic/Cubase/Ableton/FL.

### Tests

- Core tempo math (already in `tests/unit/tempo-map.test.ts`).
- Step and ramp beat↔seconds round-trips.
- Live vs offline event scheduling parity under a ramp.
- Loop/count-in/metronome under variable tempo.
- Cache invalidation on tempo-map edit; persistence/undo.
- MIDI export tempo events and import mapping.
- UI: add/drag/edit points, fixed-tempo reset, accessible numeric inputs.

### Constraints

- Monophonic/musical timing only; no automatic audio warping in this phase.
- Tempo range 40–240 BPM per project clamp.
- Very dense maps are normalized/deduped; UI should encourage bar/beat points.
- No native audio backend, no playback reload required for development.
