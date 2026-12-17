# Neural Auto-Tune research harness

This directory is **not** part of the CrateLab production bundle. It holds the
offline/browser research dependencies, audited model downloads, real fixtures
and measurement scripts for the feature-flagged neural Auto-Tune path in
`src/autotune/neural/`.

Measured results: [`../../docs/AUTOTUNE-NEURAL-RESULTS.md`](../../docs/AUTOTUNE-NEURAL-RESULTS.md).

## Quick start

```bash
cd research/neural-autotune
npm install

cd ../..
node research/neural-autotune/fetch-models.mjs
node research/neural-autotune/make-fixtures.mjs

npm run test:autotune:neural
npm run bench:neural-autotune
```

`fetch-models.mjs --skip-noncommercial` skips PC-NSF-HiFiGAN. Chiaki and
SwiftF0 are the licence-clear models.

## Models

| File | Licence | Commercial | Notes |
|---|---|---|---|
| `models/swiftf0-model.onnx` | MIT | Yes | 135,090 B; 16 kHz F0/voicing |
| `models/chiaki_vocoder_2026.12.1.onnx` | Apache-2.0 | Yes | 56.8 MB; 44.1 kHz mel/f0 vocoder |
| `models/pc_nsf_hifigan_44.1k_hop512_128bin_2025.02.onnx` | CC BY-NC-SA 4.0 | **No** | 56.6 MB; research reference only. Repo code is AGPL; only the weights are used. |

All files are SHA-256 pinned in `src/autotune/neural/models.ts` and in
`models/manifest.json` after download. The weights are git-ignored.

## Fixtures and provenance

`fixtures/manifest.json` records the source, licence and SHA-256 of every WAV:

- `aah-c3-detuned40.wav`, `riff-amin-detuned40.wav` — owned CrateLab
  formant-synthesized vocals, shifted +40 cents with
  `ffmpeg rubberband=pitch=1.023373892` (formant-preserving, duration kept).
- `twinkle-cc0-12s.wav`, `twinkle-cc0-detuned40.wav` — CC0 recording by
  Dcoetzee (Wikimedia Commons), 12 s excerpt; no score annotation is claimed.

`make-fixtures.mjs` rebuilds them from the committed owned sources and the CC0
source URL. It requires ffmpeg with the `rubberband` filter.

## Dependencies

`package.json` pins `onnxruntime-node` and `onnxruntime-web` 1.31.1. They live
here, not in the app, so `npm install` at the repository root and the production
esbuild bundle never see them. `run-ts.mjs` bundles a research script and runs it
with Node, keeping `onnxruntime-node` external.

## What runs where

- **Node:** F0 benchmark and vocoder resynthesis benchmark with
  `onnxruntime-node` CPU provider. Fast iteration; produces the committed JSON.
- **Chromium:** `scripts/test-autotune-neural-browser.mjs` builds a real page, a
  real module Worker and an ORT Web bundle; measures SwiftF0, the worker,
  Chiaki WASM (4 threads) and a WebGPU probe. Results:
  `results/browser.json`.
- **Production app:** nothing. The neural modules are only reached after
  `isNeuralAutotuneEnabled()` returns true and a caller explicitly loads ORT.

## Reproducibility notes

- Model output is deterministic on CPU; WebGPU/WASM timings vary by machine and
  thread count. The report records the thread count and browser.
- The browser harness sets COOP/COEP headers so `measureUserAgentSpecificMemory`
  and multi-thread WASM work. It does not touch Spotify.
- No script calls `npm run install:spicetify`, reloads Spotify, or writes to a
  Spotify session directory.
