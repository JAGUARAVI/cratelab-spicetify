# Variable BPM / tempo map

Status: **implemented** (phase 1, Spotify-native Web Audio only). No custom
backend and no app reload during development. Constant-BPM projects keep the
legacy timing path and load unchanged.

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

- `src/arrangement/tempoMap.ts`: typed points, normalization, tempo-at-beat,
  analytic beat↔seconds conversion, cumulative segments, seconds-per-beat,
  duration, range and fingerprints.
- `src/arrangement/tempoScheduling.ts`: the shared scheduling layer used by
  both the live transport and offline renders:
  - `scheduleSecondsAt` / `beatAtSeconds` absolute conversions,
  - `scheduleSecondsBetween` for note gates, fades and clip bounds,
  - `elapsedSecondsForBeatDistance` / `beatAfterElapsedSeconds` for lookahead
    windows, loop-brace wrapping and playhead updates,
  - `swingOffsetSeconds` local-second swing,
  - `tempoMapSignatureThrough` so a tempo edit only invalidates cache ranges
    that can actually hear it.
- `TempoPoint = { beat, bpm, curve: "linear" | "step" }`.
  - `linear` = BPM ramps between the previous point and this point.
  - `step` = BPM holds until this point, then jumps.
  - One point at beat 0 means constant tempo.
- Project BPM remains the fallback/base tempo. A project with no map, an empty
  map or a one-point map at the base tempo is the historic fixed-tempo project.
- Song events remain beat-based. Audio is scheduled at map-derived seconds.
- Composition micro-timing (groove offsets, flam/ratchet hits, per-note swing)
  and note gates convert beat/16th offsets into local seconds through the same
  schedule, so generated and transformed notes follow step and ramp tempo maps.
  Automation recording stores beats from the transport playhead and clips/macros/
  modulation routes resolve on the beat timeline, independent of tempo changes.

### Engine integration

- `ArrangementState.tempoMap?: TempoMap` is consumed by:
  - live `DawTransport`: playhead updates, seek, loop wrap, count-in,
    cached-performance segments, frozen tracks, sampler chop events and
    multi-sample clips, drum/synth 16th steps, metronome, swing offsets and
    note gate/fade lengths (local seconds between beat positions).
  - `renderArrangementAudio` / `bounceArrangementToWav`: event scheduling,
    automation breakpoints, sidechain hits, total range duration, crop
    offsets, tails, master/stem bounces and an opt-in metronome
    (`RenderArrangementOptions.metronome` / `BounceOptions.includeMetronome`)
    that follows the same map. Delivery bounces and performance caches leave
    it off so the click is never baked into a master or stem.
  - `ParallelRender`: chunk planning uses the fastest map tempo so a chunk
    never exceeds its seconds budget; `SectionStitcher` converts beats to
    frames through the same map.
  - Render-cache fingerprints: variable maps are part of performance, section
    and track-freeze fingerprints. Section fingerprints include only points up
    to the section end, so a tempo edit after a cached range leaves it valid
    while every range that can hear the edit is invalidated.
- A tempo-map edit while playing re-anchors the transport at the current
  playhead on the next scheduler tick. Already-scheduled lookahead events keep
  their times, so there is no audible jump or replayed 16th.
- Constant/missing maps deliberately omit the tempo field from fingerprints,
  so old projects keep their existing render cache instead of re-rendering.

### Persistence

- `FullDawSession.tempoMap` and project JSON `tempoMap` store the map.
- `sanitizeLoadedArrangement` normalizes points, guarantees beat 0, clamps BPM
  into 40–240 and drops points past the arrangement.
- `migrateProjectSession` normalizes a map when present and leaves legacy
  projects untouched (no map).
- Undo/redo history, the localStorage autosave mirror, named sessions and the
  MCP state snapshot all carry the map.

### MIDI

- Export writes tempo events at map points. A `linear` segment is written as
  intermediate tempo events (16 per beat at most) so a receiving DAW
  reproduces the ramp; `step` points are single jump events. Note timing stays
  beat-based in every case.
- Import keeps note timing in beats and imports multi-event tempo maps as
  `step` points (MIDI tempo events are instantaneous jumps). `useFileTempo:
  false` preserves the existing map.

### MCP

- `get_tempo_map` / `set_tempo_map({bpm, points, clear})`.
- `get_project_summary` includes the map, fixed/variable state, range and
  duration in seconds.
- `validate_project` reports tempo-map ordering, range and out-of-song points.

### UI

- A collapsible **Tempo** section in the Sequencer on the shared beat timeline:
  - click to add a point (snapped to the 1/16 grid),
  - drag vertically for BPM and horizontally for beat,
  - per-point Ramp/Step toggle,
  - numeric BPM input for the selected point,
  - Delete point / Fixed tempo reset,
  - min/max range and point-count readout,
  - current BPM in the transport and ruler,
  - keyboard controls on point buttons (Left/Right move beat, Up/Down change
    BPM, Delete removes, Shift for coarse steps),
  - ARIA labels and a container-query layout for narrow panels.
- This is the **global tempo track**, not the per-track parameter automation
  lanes (volume/pan/filter/send), matching Logic/Cubase/Ableton/FL.

## Known limitation: no audio auto-warp

**Audio clips are not automatically time-stretched in this phase.** Tempo-map
changes alter *when* beat-based material plays (sampler chop events, drum
steps, NovaSynth notes, metronome, swing, MIDI). Multi-sample clip bounds are
converted through the map to decide how much audio is used, but the clip's
`playbackRate` is never changed to fit a new tempo, so the source audio is not
warped. A future clip warp/stretch mode is required for audio content to
follow the tempo map. The Tempo lane states this in the UI, and the MCP guide
repeats it.

## Tests

- Core tempo math: `tests/unit/tempo-map.test.ts`.
- Integration: `tests/unit/tempo-integration.test.ts` covers live cached
  segment timing under step/ramp maps, playhead/re-anchor, count-in local
  tempo, loop-path wrapping, live/offline scheduling parity, sanitize/migrate,
  section fingerprint invalidation and MIDI tempo export.
- Real browser render: `tests/render-harness.ts` checks rendered duration and
  step-map event onset through `OfflineAudioContext`.
- UI: `src/ui/arrangement.render.test.tsx` (SSR/ARIA) and
  `scripts/test-tempo-ui.mjs` (real click-to-add, numeric BPM, curve toggle,
  collapse and fixed-tempo reset in headless Firefox).
- Persistence: `src/store/persistence.test.ts` mirrors a tempo map.

## Constraints

- Musical timing only; no automatic audio warping in this phase.
- Tempo range 40–240 BPM per project clamp.
- Very dense maps are normalized/deduped; the UI encourages beat/bar points.
- No native audio backend, no playback reload required for development.
