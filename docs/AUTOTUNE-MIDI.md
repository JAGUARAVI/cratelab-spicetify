# Auto-Tune MIDI and target notes (A3)

Status: implemented on `feature/autotune-target`.

This workstream adds the instrument/MIDI half of Auto-Tune:

- deterministic scale/chord snap for NovaSynth notes and sampler steps,
- a real MIDI-follow target timeline that the live Auto-Tune node can read,
- piano-roll and chop-timeline controls that use the existing key/scale state.

The shared contract in `src/autotune/types.ts` and `src/autotune/pitch.ts` is
unchanged. No NodeDefinitions, live DSP or studio DSP files are touched.

## Files

| File | Purpose |
|---|---|
| `src/autotune/midi.ts` | pure scale/chord targeting, strength/range/humanize, synth + sampler transforms, target timelines |
| `src/autotune/midiFollow.ts` | owner-scoped target bus consumed by the live node/transport |
| `src/ui/AutotuneMidiPanel.tsx` | shared Auto-Tune MIDI panel (piano roll and sampler) |
| `src/ui/PianoRoll.tsx` | toolbar button, panel host, undoable apply, target marking |
| `src/ui/DawSequencer.tsx` | sampler chop-timeline button, panel host, undoable apply |
| `tests/unit/autotune-midi.test.ts` | targeting, strength, range, humanize, determinism, undo payload, timelines, bus |
| `tests/unit/autotune-midi-ui.test.tsx` | server-rendered panel/piano-roll controls |

## Musical semantics

### Target selection

`autotuneMidiTarget()` uses the shared `nearestAutotuneMidi()` so a note in the
active key/scale is never moved. Chord tones supplied by the UI are additional
allowed targets:

- a note already on a chord tone is left alone, even if that pitch class is
  outside the scale (borrowed chords / secondary dominants),
- equal-distance ties prefer the chord tone,
- `chordToneBias` (0..2 semitones) can pull notes toward a borrowed chord when
  the scale note is closer. The UI defaults to 0.

### Strength

`strength` interpolates the correction in semitones, then rounds to the nearest
MIDI note. A perfect 50% correction is a tie and keeps the original note, so
strength behaves symmetrically for sharp and flat errors:

| Note | Target | Strength | Result |
|---|---|---|---|
| C#4 (61) | D4 (62) | 0.50 | C#4 (tie keeps the original) |
| C#4 (61) | D4 (62) | 0.51 | D4 |
| F4 (65) | E4 (64) | 0.50 | F4 |
| F4 (65) | E4 (64) | 0.60 | E4 |

This is honest for discrete MIDI: sub-half-semitone corrections cannot be
represented on a note number, so they leave the note unchanged. The live node
still performs continuous cent-level correction on audio.

### Correction range

A note whose target is further than `rangeSemitones` away is left untouched.
Out-of-range notes are reported separately in the UI preview and never guessed
into a different key.

### Humanize and transition

`humanize` is deterministic (FNV-1a hash of step/beat/pitch/duration, no
`Math.random`):

- sustained notes (one beat or longer) are relaxed more than short notes,
- at maximum humanize a sustained one-semitone error is deliberately preserved,
- identical input always produces identical output, so undo/reload and tests
  are stable.

`transitionMs` is attached to every target-timeline note. The live node uses
`targetTransitionAtBeat()` to glide from the previous target to the new one
with a real progress value.

## NovaSynth and sampler integration

### NovaSynth

`snapAutotuneSynthSteps(steps, settings, { scope, selection })`:

- `scope: "track"` corrects every melodic note,
- `scope: "selection"` corrects only the supplied `step:midi` keys,
- preserves velocity, length and pitch curves,
- snaps `slideToMidi` too and removes a no-op glide,
- selected notes win collisions with unselected notes,
- returns `{ before, after, changed, examined, inTune, outsideRange, selection }`.

`before` is a real undo payload. The keyboard handlers call `onBeginEdit()`
before `onUpdateTrack`, so the normal DAW undo stack restores the exact prior
arrangement.

### Sampler

Sampler steps have no absolute note number, but the app already defines a
stable chromatic identity: MIDI 60 = `chromaticOffset: 0` (the Web MIDI and
chromatic keyboard path both use `note - 60`). Therefore:

```ts
samplerEventMidi({ chromaticOffset: 3 })        // 63
samplerEventWithMidi(event, 62)                 // chromaticOffset: 2
```

`snapAutotuneSamplerEvents()` rewrites only `chromaticOffset`; it never changes
slice pitch, detune or sample assets. It supports whole-track and selected-clip
scopes and is undoable through the arrangement undo stack.

## MIDI-follow target bus

The piano roll / sampler panel publishes actual notes, never a generated
melody. Empty tracks or empty selections publish an inactive target.

```ts
import {
  autotuneMidiFollowTargetAtBeat,
  autotuneMidiFollowTransitionAtBeat,
} from "../autotune/midiFollow";

// On each transport tick (or inside the live node):
const targetMidi = autotuneMidiFollowTargetAtBeat(songBeat);
const glide = autotuneMidiFollowTransitionAtBeat(songBeat, bpm, transitionMs);
```

`autotuneMidiFollowStore.getSnapshot()` exposes `{ active, notes, key, scale,
mode, transitionMs, owner, revision, ... }`. `subscribe()` is available for a
push-based integration. The bus is module-level and dependency-free so the
transport/live node does not need React.

While the Sequencer workspace is mounted, its piano-roll/sampler surface owns
the target: closing the Auto-Tune panel keeps the target running (the target
lane and button ring stay visible), and leaving the Sequencer workspace clears
it. A host that needs the target to survive workspace switches can publish the
same notes from AppShell/transport with its own owner id; the store API is the
same.

Wiring for A1's live node is one call per transport tick: when non-null,
`targetMidi` replaces the scale/chord target for that beat; `glide.progress`
and `glide.fromMidi` drive the existing retune/transition smoothing. The live
node remains responsible for its own retune/humanize DSP; the bus only supplies
the target note and transition window.

Compact JSON helpers (`serializeTargetTimeline`, `parseTargetTimeline`) are
available if the FX node stores its target melody in an `FxNodeData` string
param instead of reading the bus.

## UI

Piano roll toolbar: **Auto-Tune MIDI** opens the panel. It shares the existing
Key/Scale selects, exposes strength/range/humanize/transition, chord-aware mode
(from the selection), apply-to-selection, apply-whole-track, and MIDI follow
(whole track or selection). Notes that are part of the live follow target get a
dashed marker.

Sampler chop timeline: **Auto-Tune MIDI** in the track-section header opens the
same panel, scoped to selected clips or all clips. The panel shows a live
target readout at the current beat and a preview count before applying.

No controls are decorative: every apply path runs the pure transform and
commits through the normal undoable track update.

## Verification

```bash
npm run typecheck
node scripts/test.mjs
npm run build
```

The unit suite covers target selection (scale/chord), strength symmetry, range,
deterministic humanize, synth/sampler transforms, collision handling, undo
payloads, target lookup, transition windows, serialization and the follow bus.
