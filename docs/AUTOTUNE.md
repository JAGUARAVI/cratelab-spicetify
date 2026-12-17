# Auto-Tune implementation

Status: active parallel workstreams.

Goal: a real monophonic Auto-Tune feature inside CrateLab/Spotify Web Audio, no
native bridge or custom audio backend. Use the shared contract in
`src/autotune/types.ts` and `src/autotune/pitch.ts`.

## Product behaviour

- Real-time Auto-Tune FX node usable on a track or FX bus for vocals, vocal
  chops, bass/lead/flute-style monophonic instruments.
- Key + scale / chromatic targeting, retune speed, humanize, transition,
  vibrato preservation, formant shift, transpose, mix, tracking sensitivity,
  correction range.
- Separate Studio/Offline path using TD-PSOLA for formant-preserving correction
  of a selected slice/sample/vocal asset.
- MIDI scale-snap: correct melodic synth/sampler notes to the active key/scale.
- UI: tuner/pitch graph, clearly labelled detected vs target pitch, presets
  (Hard Tune, Melodic Trap, Natural, Subtle, Robot, Bright Pop).
- No fake controls; unsupported polyphonic operation is labelled explicitly.

## DSP contract

- Pitch detection: YIN (FFT or time-domain) with parabolic interpolation,
  voiced/unvoiced confidence, first-dip handling to avoid octave errors.
- Live correction: pitch-synchronous delay line: read through a delay at the
  corrected ratio, splice whole periods, crossfade; keep delay under one period.
- Studio correction: TD-PSOLA: pitch marks, two-period Hann grains, overlap-add
  at corrected spacing, formant preservation; optional grain resampling for
  deliberate formant shift.
- Retune: IIR smoothing where retuneMs is time to 50% of target; transition
  glides between notes; humanize relaxes sustained notes; vibrato preserves or
  scales detected vibrato.
- Detect/correct only monophonic sources; unpitched consonants/noise pass
  through or crossfade. Strings/chords are out of scope.
- CPU: preallocated buffers, no allocation in the per-sample hot path, analysis
  every 2–5 ms, cap at a documented voice/latency budget.

## Shared contract (already in main)

- `src/autotune/types.ts`: params, clamping, key/scale targeting, MIDI target
  lookup, note labels.
- `src/autotune/pitch.ts`: YIN detector.
- `src/autotune/types.test` coverage lives in `tests/unit/autotune-core.test.ts`.

## Workstreams

### A1 — live Auto-Tune FX node
Worktree `autotune-live`, branch `feature/autotune-live`.
- `src/autotune/live.ts`: real-time processor state, delay-line/period-splice
  shifter, retune/target smoothing, formant-preserving defaults.
- AudioWorklet processor source/preload (blob module) OR a real ScriptProcessor
  fallback if AudioWorklet cannot be synchronously wired; document exact path.
- Add `autotune` to `NodeType`, `NODE_DEFINITIONS`, `createDspNode` and graph
  validation; node params map to the shared contract.
- Presets, parameter descriptions, tests for pitch/target/smoothing; offline
  render must include the node.
- Do not edit the studio/MIDI/UI files owned by A2–A4 except minimal imports.

### A2 — studio TD-PSOLA + sample/slice autotune
Worktree `autotune-studio`, branch `feature/autotune-studio`.
- `src/autotune/psola.ts`: pitch marks, grains, overlap-add, formant-preserving
  pitch correction, optional formant shift; pure buffer API for tests.
- `src/autotune/studio.ts`: analyze + correct an AudioBuffer to key/scale,
  render to a new asset or update a slice non-destructively with undo.
- UI panel/action in the sampler/slice workflow: key/scale, retune, formant,
  transpose, audition, apply. Add tests with measured F0/duration/level.
- No NodeType/NodeDefinitions edits; A1 owns those.

### A3 — MIDI target notes and scale snap
Worktree `autotune-target`, branch `feature/autotune-target`.
- `src/autotune/midi.ts`: scale-snap notes/steps with strength/range/humanize,
  chord/scale aware, deterministic; target-note timeline helpers.
- Piano-roll/step UI: Auto-Tune MIDI button/controls using the existing
  scale/key controls; optional MIDI target-note lane for the live node.
- Per-track/instrument support for melodic synth and sampler tracks.
- Tests for target selection, note relationships, and undoable transforms.
- Use the shared types; do not edit `types.ts`, `pitch.ts`, NodeDefinitions or
  the live node.
- Implementation: `src/autotune/midi.ts`, `src/autotune/midiFollow.ts`,
  `src/ui/AutotuneMidiPanel.tsx`; see `docs/AUTOTUNE-MIDI.md`.

### A4 — tuner/pitch graph, presets and integration UI
Worktree `autotune-ui`, branch `feature/autotune-ui`.
- `src/ui/AutotuneTuner.tsx`: tuner gauge + scrolling pitch graph + target note
  readout, fed by the live node/Analyser (no fake data).
- `src/ui/AutotunePanel.tsx`: controls for the shared params, presets, scale
  keyboard, mode explanation and latency/quality note.
- `src/autotune/presets.ts`: real preset parameter sets.
- Wire the panel into the Node FX editor / track FX surface without changing
  the DSP files; add UI tests and accessible labels.
- Do not edit NodeDefinitions/live/studio/MIDI files.

## Rules

- No app reload, `install:spicetify`, Spotify/hub restart or session-directory
  writes from any worktree. Build/test only.
- No mock/dummy/TODO/placeholder/synthetic product audio. Test signals are
  allowed only as test fixtures.
- Run typecheck/build/tests and commit to the branch.
- If a requirement cannot be met in one workstream, implement the real partial
  path and document the exact blocker; do not fake it.

## Later

After A1–A4 are integrated and reviewed, evaluate a neural research Auto-Tune
(ONNX/WebGPU source-filter or diffusion/flow pitch correction) against the
real-time DSP baseline. Neural work is a separate phase and must not block the
shipping DSP feature.
