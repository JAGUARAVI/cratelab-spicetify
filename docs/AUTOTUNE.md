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
- `src/autotune/pitch.ts`: YIN detector. `YinAnalyzer` is the reusable,
  preallocated form used by the live node; `detectPitchYin` remains the one-shot
  API used by tests and analysis tools.
- `src/autotune/types.test` coverage lives in `tests/unit/autotune-core.test.ts`.

## Workstreams

### A1 — live Auto-Tune FX node (implemented)
Worktree `autotune-live`, branch `feature/autotune-live`.

- `src/autotune/live.ts`: real-time processor state, YIN tracking, target
  selection with hysteresis, retune/transition smoothing, humanize, vibrato
  preservation, correction range, transpose, mix, and a pitch-synchronous
  delay-line/period-splice shifter.
- `src/autotune/pitch.ts`: extracted `YinAnalyzer` (preallocated scratch) so the
  audio callback does not allocate per analysis frame. `detectPitchYin` is
  unchanged for callers.
- `autotune` is part of `NodeType`, `NODE_DEFINITIONS`, `createDspNode`, the
  Fusion palette (generic `NODE_DEFINITIONS` category list), the in-app FX
  manual and the MCP node catalogue.
- Tests: `tests/unit/autotune-live.test.ts` (tracking, target/hysteresis,
  correction, transition, transpose, vibrato, humanize, range, mix,
  silence/noise, stereo, graph wiring) and a real `OfflineAudioContext` render
  check in `tests/autotune-render-harness.ts` (`npm run test:autotune`).

#### Exact live path and why it is `ScriptProcessorNode`

The Fusion graph is compiled synchronously by `createDspNode` and then rendered
immediately, both live and in `OfflineAudioContext`. `AudioWorklet` requires an
asynchronous `audioWorklet.addModule()` before `new AudioWorkletNode(...)`, so it
cannot be guaranteed ready at that synchronous compile point (and offline
contexts need their own module load). The node therefore uses a real
`ScriptProcessorNode` with a 256-frame buffer. It is not a no-op or fallback
stub: the same `AutotuneProcessor` runs sample-by-sample in live playback and in
offline bounces, and the render harness verifies a 445.1 Hz input comes out at
440 Hz.

Trade-offs and limits:

- Main-thread DSP. Measured ~2% of realtime for one node for 10 s of 48 kHz audio
  on the development machine (Node harness); the browser is slower but the node
  is still far below realtime. Analysis is ~4 ms / adaptive 20–40 ms window.
- Added latency: Chromium's `ScriptProcessorNode` double-buffers the 256-frame
  block; the offline mix-zero passthrough measures 512 frames (10.7 ms at
  48 kHz). Add the shifter delay, which stays within roughly 0.25–1.25 input
  periods (≈1–6 ms for 100–400 Hz, up to ~12 ms at 65 Hz). The detection window
  adds response lag, not audio latency. `getState().latencySamples` reports the
  current delay-line value.
- Stereo: both channels share one detector and one ratio/period state, so the
  stereo image is preserved. Mono input is duplicated to stereo by Web Audio.
- Unvoiced/silent input and notes outside Correction Range fade to the dry path
  over ~12 ms; the wet/dry mix is smoothed over ~10 ms.
- Formant shift is **not** implemented live. The shifter moves the spectral
  envelope with the pitch, as a delay-line shifter must. `AutotuneParams`
  accepts `formantSemitones`, but the live node pins it to 0 and reports
  `formantSupported: false`; the TD-PSOLA studio path (A2) owns formant
  preservation/shift.
- Monophonic only. Chords, stacked vocals and polyphonic instruments are not
  valid input; the manual and node docs state this explicitly.
- Offline verification runs in Chromium (`npm run test:autotune`) because that
  is Spotify Desktop's engine. Firefox's current `OfflineAudioContext`
  implementation drops `ScriptProcessorNode` blocks even for a bare passthrough,
  so the shared Firefox render suite cannot host this check. The DSP itself is
  browser-independent and the same class runs in both places; the limitation is
  Firefox's offline ScriptProcessor scheduling, not the node.

Do not edit the studio/MIDI/UI files owned by A2–A4 except minimal imports.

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

The phase-two prototype is documented in
[`AUTOTUNE-NEURAL-RESULTS.md`](AUTOTUNE-NEURAL-RESULTS.md). It is feature-flagged
off, browser-only, and does not change the shipping DSP path.
