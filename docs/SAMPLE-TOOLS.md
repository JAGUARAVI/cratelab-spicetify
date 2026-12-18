# Sample tools: time, pitch, formant and delivery

Status: **implemented** in `feature/complete-sampler`. Pure TypeScript DSP,
offline, no native backend.

## Algorithms

`src/sampler/timeStretch.ts` provides two real time-stretch engines and shared
pitch/formant helpers:

- **WSOLA** — waveform-similarity overlap-add. Hann frames, 75% overlap, a
  normalised cross-correlation search around the natural source advance. Good
  for drums, plucks and speech; keeps transients coherent.
- **Phase vocoder** — radix-2 FFT (`src/sampler/fft.ts`), Hann analysis/synthesis,
  expected-phase propagation and true-frequency integration at the synthesis
  hop. Better for sustained tonal material.
- **Pitch shift** — resample by the pitch factor (windowed-sinc, 32 taps), then
  time-stretch back by the same factor. Duration is preserved.
- **Formant shift** — phase-vocoder resynthesis with a cepstrally smoothed
  magnitude envelope warped by the semitone factor. Pitch and duration stay
  fixed; the spectral envelope moves.
- **Resample** — band-limited windowed-sinc to 22.05/44.1/48/96 kHz.
- **Dither** — deterministic TPDF and first-order error-feedback shaping
  (`src/sampler/quantize.ts`), 8/16/24/32-bit, interleaved PCM bytes.

The DSP is a pure `Float32Array` API, so Node tests measure duration, pitch,
spectral centroid and noise floor directly.

## Non-destructive commands

`src/sampler/sampleEdits.ts` defines `SampleEdit` commands:

```ts
trim | gain | normalize | fade | reverse |
timeStretch | pitchShift | formantShift | resample |
quantize (bit depth + dither)
```

`applySampleEdits(source, sampleRate, edits)` always clones the source and
applies commands in order. `SampleEditStack` provides undo/redo over the command
list. The source `AudioBuffer`, project asset and slice bank are untouched until
the user presses **Render as new asset**, which creates a new project asset and
switches the sampler track to it; the original asset and the normal undo
snapshot remain available.

## UI

The Sampler tab includes **Sample tools** (`src/ui/SamplerToolsPanel.tsx`):

- algorithm selector (WSOLA / phase vocoder),
- stretch ratio, pitch, formant, resample target, gain, fade in/out,
- bit depth (8/16/24/32) and dither (none/TPDF/TPDF+shaping),
- add commands for normalize, reverse, dither and trim-to-selection,
- live readout: command count, duration, peak, RMS and sample rate,
- command list with per-command remove, undo/redo/clear,
- Preview (real `AudioBuffer` through the audio engine) and Render as new asset.

The working source is always the whole decoded sample, so gain/reverse/fade/
normalize/pitch/formant renders keep the chop bank and slice timing valid.
Duration-changing commands (trim, time-stretch, resample) intentionally change
the sample length; the original asset and undo snapshot remain. When a chop is
selected, **Trim to selection** reduces the working source to that chop.

## Tests

- `tests/unit/sample-processing.test.ts`: WSOLA and phase-vocoder duration/pitch,
  stereo, +12 st pitch shift, formant centroid shift with a stable fundamental,
  resampling, TPDF/shaped dither, source immutability, command composition and
  the edit stack.
- `tests/render-harness.ts`: a pitch-shifted buffer is played through a real
  `OfflineAudioContext` and measured at 440 Hz.
- `scripts/test-features-ui.mjs`: sample-tools panel presence and command-stack
  interaction in headless Chrome.

## Limits

- Processing is offline and CPU-bound; very long assets take longer than
  realtime. The editor previews the selected chop by default.
- WSOLA is the transient-safe default; phase vocoder can smear sharp attacks.
- Pitch shift and time-stretch are independent operations; apply formant shift
  after pitch shift if both are needed.
- Dither is applied at render/export, not while previewing floating-point audio.
