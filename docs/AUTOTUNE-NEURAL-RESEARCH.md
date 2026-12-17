# Neural Auto-Tune research plan

Status: phase two research prototype implemented (branch
`feature/autotune-neural`). No native audio backend. This is an offline-first
research track; the shipping real-time path remains the DSP engine. Measured
results, model hashes and licence findings are in
[`AUTOTUNE-NEURAL-RESULTS.md`](AUTOTUNE-NEURAL-RESULTS.md).

## What the research frontier says

- **Diff-Pitcher (WASPAA 2023)** — diffusion pitch controller + BigVGAN vocoder;
  target-F0-conditioned mel synthesis. Strong naturalness, expensive iterative
  inference, not suitable for live monitoring in a browser.
- **ConTuner (IJCNN 2024)** — diffusion singing beautification conditioned on
  corrected pitch and expressiveness; adds style/emotion, not just tuning.
- **BERT-APC (arXiv 2511.20006, 2025)** — reference-free context-aware note
  target prediction with MusicBERT; note-level correction preserves intra-note
  vibrato/slides. Reported MOS 4.32 vs AutoTune 3.22 and Melodyne 3.08 in their
  test. Best reference for “what note did the singer mean?”.
- **StylePitcher (ICASSP 2026)** — rectified-flow pitch-curve generation that
  follows singer style; useful for expressive target curves rather than literal
  quantization.
- **Neurodyne (Interspeech 2025)** — adversarial pitch-independent
  representation + cycle consistency; identity/timbre preservation.
- **PitchFlower (2025)** — flow-based neural audio codec with explicit pitch
  controllability.
- **PC-NSF-HiFiGAN / PC-DDSP (2023–2025)** — pitch-controllable neural
  vocoders; PC-NSF-HiFiGAN is available as ONNX (44.1 kHz/hop512/128 mel,
  −12..+12 st, CPU realtime in OpenUtau). Weights are non-commercial.
- **SwiftF0 / ONNX pitch detectors** — small neural F0 models (hundreds of KB)
  are practical off-thread detectors; Mahogany uses SwiftF0 + YIN fallback.

The research consensus: separate **what note was intended** from **audio
resynthesis**. Context-aware note prediction improves naturalness more than
harder quantization; a pitch-controllable vocoder or TD-PSOLA handles the audio.

## Feasible CrateLab phase plan

### Phase N1 — target intelligence (no neural audio yet)
- Note segmentation + stationary-pitch estimator from the DSP pitch track.
- Context-aware target note selection:
  - scale/chord context,
  - previous/next notes, motif repetition, key detection,
  - user MIDI target notes,
  - confidence-aware correction (leave scoops/slides/vibrato alone).
- Preserve intra-note pitch curves: correct the note centre, not every frame.
- This can ship in the DSP path and improve perceived naturalness immediately.

### Phase N2 — neural pitch detector
- Evaluate SwiftF0-class ONNX model for F0/voicing, running on WebGPU/WASM
  off the audio thread; YIN fallback.
- Compare cents error, octave errors, latency and CPU on public-domain/owned
  vocal fixtures.
- Do not use a model with unclear licensing.

### Phase N3 — neural resynthesis (offline)
- Evaluate a pitch-controllable vocoder on exported note-level target F0:
  - PC-NSF-HiFiGAN ONNX (fast, 44.1 kHz, pitch ±12 st; non-commercial weights),
  - an in-house trained small source-filter/DDSP model with a permissive
    dataset,
  - Diff-Pitcher/BigVGAN only as a quality reference, not a shipping dependency.
- Inputs: source mel or source audio features + frame-level target F0 + voicing.
- Outputs: corrected waveform at original duration.
- Must preserve identity/formants; evaluate with MCD/formant distance and
  listening tests, not just F0 accuracy.
- Browser runtime: ONNX Runtime Web (WebGPU/WASM), model size and RTF budget.
  No native service.

### Phase N4 — hybrid
- Real-time: DSP pitch-synchronous correction.
- Offline “Neural Studio” mode: neural target curve + neural vocoder or
  TD-PSOLA resynthesis, rendered as a new asset.
- If neural inference is unavailable/slow, fall back to the DSP studio path
  with a clear status.

## Evaluation harness

- Public-domain or licensed vocal fixtures, with known F0 and note targets.
- Metrics:
  - F0 RMSE/cents, raw pitch accuracy, octave-error rate,
  - note-boundary and vibrato preservation,
  - formant distance, spectral distortion, MCD if using mel vocoders,
  - duration/level/loudness parity,
  - RTF, peak memory, WebGPU/WASM fallback behaviour.
- Listening tests: A/B against TD-PSOLA, AutoTune/Melodyne reference renders
  where legally available; blind preference and “robotic vs natural” rating.
- Report hardware/browser and model licence in the results.

## Model/licence guardrails

- Do not ship AGPL plugin code or non-commercial weights without explicit
  product approval. PC-NSF-HiFiGAN weights are non-commercial; Diff-Pitcher
  weights/code need a licence audit.
- Prefer a model trained on owned/licensed data or permissive public datasets.
- Neural voice conversion is not pitch correction; avoid changing singer
  identity.

## Implemented (2026-12-18)

- SwiftF0 ONNX F0/voicing behind a default-off flag, with YIN fallback and a
  real module Worker.
- Note-level context-aware target prediction preserving intra-note contour.
- Browser-only pitch-controllable vocoder harness (Chiaki Apache-2.0 integrated;
  PC-NSF-HiFiGAN gated as non-commercial research).
- F0/formant/MCD/level/RTF/memory benchmarks and browser harness.
- See `AUTOTUNE-NEURAL-RESULTS.md`; code in `src/autotune/neural/` and
  `research/neural-autotune/`.

## Non-goals

- Real-time diffusion in Spotify.
- Polyphonic DNA editing.
- Native plugin/backend dependency.
- Cloud inference or uploading user audio.
